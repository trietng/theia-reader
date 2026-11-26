package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/jdkato/prose/v3/tag"
	"github.com/jdkato/prose/v3/tokenize"
	nethtml "golang.org/x/net/html"
)

const (
	defaultWiktionaryAPIBase = "https://en.wiktionary.org/api/rest_v1/page/definition"
	wiktionaryWebBase        = "https://en.wiktionary.org/wiki"
	wiktionaryUserAgent      = "TheiaReader/0.1 (desktop-ebook-reader; local-dictionary-lookup)"
	wiktionaryCachePrefix    = "wiktionary_en_v1:"
	wiktionaryCacheTTL       = 7 * 24 * time.Hour
	maxDictionaryWords       = 15
	maxDictionaryConcurrency = 4
	maxDefinitionsPerPOS     = 6
	maxExamplesPerDef        = 2
	wiktionaryHTTPTimeout    = 8 * time.Second
)

// DictionaryDefinition represents a single plain-text definition and optional usage examples.
type DictionaryDefinition struct {
	Definition string   `json:"definition"`
	Examples   []string `json:"examples"`
}

// DictionaryPartOfSpeech groups English definitions for a specific part of speech.
type DictionaryPartOfSpeech struct {
	PartOfSpeech string                 `json:"partOfSpeech"`
	Definitions  []DictionaryDefinition `json:"definitions"`
}

// DictionaryWordResult holds the prose POS tag and Wiktionary definitions for one extracted word.
type DictionaryWordResult struct {
	Word          string                   `json:"word"`
	LookupTerm    string                   `json:"lookupTerm"`
	PosTag        string                   `json:"posTag"`
	PosLabel      string                   `json:"posLabel"`
	Found         bool                     `json:"found"`
	Cached        bool                     `json:"cached"`
	WiktionaryURL string                   `json:"wiktionaryUrl"`
	Entries       []DictionaryPartOfSpeech `json:"entries"`
	Error         string                   `json:"error"`
}

// DictionaryLookupResponse is returned by DictionaryService.LookupEnglishText.
type DictionaryLookupResponse struct {
	OriginalText string                 `json:"originalText"`
	TotalWords   int                    `json:"totalWords"`
	Truncated    bool                   `json:"truncated"`
	Words        []DictionaryWordResult `json:"words"`
}

// DictionaryService tokenizes selected English text with prose/v3 and looks up per-word definitions
// via the English Wiktionary REST v1 API with local KVStore caching.
type DictionaryService struct {
	kvStore    *KVStore
	apiBaseURL string
	httpClient *http.Client

	nlpOnce   sync.Once
	tokenizer *tokenize.Tokenizer
	tagger    *tag.Tagger
	nlpErr    error
}

// NewDictionaryService creates a DictionaryService backed by the English Wiktionary REST API and optional KVStore cache.
func NewDictionaryService(kvStore *KVStore) *DictionaryService {
	return newDictionaryServiceWithEndpoint(
		kvStore,
		defaultWiktionaryAPIBase,
		&http.Client{Timeout: wiktionaryHTTPTimeout},
	)
}

func newDictionaryServiceWithEndpoint(kvStore *KVStore, apiBaseURL string, client *http.Client) *DictionaryService {
	if client == nil {
		client = &http.Client{Timeout: wiktionaryHTTPTimeout}
	}
	return &DictionaryService{
		kvStore:    kvStore,
		apiBaseURL: strings.TrimRight(apiBaseURL, "/"),
		httpClient: client,
	}
}

func (s *DictionaryService) ensureNLP() (*tokenize.Tokenizer, *tag.Tagger, error) {
	s.nlpOnce.Do(func() {
		s.tokenizer = tokenize.ForLanguage("en")
		s.tagger, s.nlpErr = tag.New()
	})
	return s.tokenizer, s.tagger, s.nlpErr
}

type extractedWord struct {
	Word     string
	PosTag   string
	PosLabel string
	IsProper bool
}

var contractionClitics = map[string]struct{}{
	"'s":  {},
	"n't": {},
	"'re": {},
	"'ve": {},
	"'ll": {},
	"'d":  {},
	"'m":  {},
	"'t":  {},
	"s'":  {},
}

func normalizeTextForProse(text string) string {
	replacer := strings.NewReplacer(
		"\u2019", "'",
		"\u2018", "'",
		"\u201c", `"`,
		"\u201d", `"`,
		"\u2014", " — ",
		"\u2013", " – ",
	)
	return replacer.Replace(strings.TrimSpace(text))
}

func containsASCIILetter(s string) bool {
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
			return true
		}
	}
	return false
}

func pennToDisplayPOS(pennTag string) string {
	switch tag.ToUniversal(pennTag) {
	case "NOUN":
		return "Noun"
	case "PROPN":
		return "Proper noun"
	case "VERB":
		return "Verb"
	case "AUX":
		return "Verb"
	case "ADJ":
		return "Adjective"
	case "ADV":
		return "Adverb"
	case "PRON":
		return "Pronoun"
	case "DET":
		return "Determiner"
	case "ADP":
		return "Preposition"
	case "CCONJ", "SCONJ":
		return "Conjunction"
	case "INTJ":
		return "Interjection"
	case "PART":
		return "Particle"
	default:
		return ""
	}
}

func (s *DictionaryService) extractEnglishWords(text string) ([]extractedWord, int, bool, error) {
	normalized := normalizeTextForProse(text)
	if normalized == "" {
		return nil, 0, false, nil
	}

	tokenizer, tagger, err := s.ensureNLP()
	if err != nil {
		return nil, 0, false, fmt.Errorf("failed to initialize prose NLP tagger: %w", err)
	}

	tokens := tokenizer.Tokenize(normalized)
	if len(tokens) == 0 {
		return nil, 0, false, nil
	}
	tagger.TagTokens(tokens)

	seen := make(map[string]struct{}, len(tokens))
	allWords := make([]extractedWord, 0, len(tokens))

	for _, tok := range tokens {
		raw := strings.TrimSpace(tok.Text)
		if raw == "" {
			continue
		}
		lowerRaw := strings.ToLower(raw)
		if _, isClitic := contractionClitics[lowerRaw]; isClitic {
			continue
		}

		univ := tag.ToUniversal(tok.Tag)
		if univ == "PUNCT" || univ == "SYM" || univ == "NUM" {
			continue
		}

		cleaned := strings.Trim(raw, `'".,;:!?()[]{}—–-`)
		if cleaned == "" || !containsASCIILetter(cleaned) {
			continue
		}
		lowerCleaned := strings.ToLower(cleaned)
		if _, isClitic := contractionClitics[lowerCleaned]; isClitic {
			continue
		}
		if _, dup := seen[lowerCleaned]; dup {
			continue
		}
		seen[lowerCleaned] = struct{}{}

		allWords = append(allWords, extractedWord{
			Word:     cleaned,
			PosTag:   tok.Tag,
			PosLabel: pennToDisplayPOS(tok.Tag),
			IsProper: tok.Tag == "NNP" || tok.Tag == "NNPS",
		})
	}

	total := len(allWords)
	truncated := false
	if total > maxDictionaryWords {
		allWords = allWords[:maxDictionaryWords]
		truncated = true
	}
	return allWords, total, truncated, nil
}

// LookupEnglishText breaks selected English text into unique words using prose/v3
// and fetches English definitions for each word from Wiktionary (with KVStore caching).
func (s *DictionaryService) LookupEnglishText(text string) (DictionaryLookupResponse, error) {
	trimmed := strings.TrimSpace(text)
	resp := DictionaryLookupResponse{
		OriginalText: trimmed,
		Words:        []DictionaryWordResult{},
	}
	if trimmed == "" {
		return resp, nil
	}

	words, total, truncated, err := s.extractEnglishWords(trimmed)
	if err != nil {
		return resp, err
	}
	resp.TotalWords = total
	resp.Truncated = truncated
	if len(words) == 0 {
		return resp, nil
	}

	results := make([]DictionaryWordResult, len(words))
	sem := make(chan struct{}, maxDictionaryConcurrency)
	var wg sync.WaitGroup

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	for i, w := range words {
		wg.Add(1)
		go func(idx int, word extractedWord) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			results[idx] = s.lookupSingleWord(ctx, word)
		}(i, w)
	}
	wg.Wait()

	resp.Words = results
	return resp, nil
}

type cachedWiktionaryEntry struct {
	FetchedAt  int64                    `json:"fetchedAt"`
	LookupTerm string                   `json:"lookupTerm"`
	Found      bool                     `json:"found"`
	Entries    []DictionaryPartOfSpeech `json:"entries"`
}

func (s *DictionaryService) readCache(cacheKey string) (*cachedWiktionaryEntry, bool) {
	if s.kvStore == nil {
		return nil, false
	}
	raw, ok, err := s.kvStore.Get([]byte(wiktionaryCachePrefix + cacheKey))
	if err != nil || !ok || len(raw) == 0 {
		return nil, false
	}
	var entry cachedWiktionaryEntry
	if err := json.Unmarshal(raw, &entry); err != nil {
		return nil, false
	}
	if time.Since(time.UnixMilli(entry.FetchedAt)) > wiktionaryCacheTTL {
		return nil, false
	}
	return &entry, true
}

func (s *DictionaryService) writeCache(cacheKey string, entry cachedWiktionaryEntry) {
	if s.kvStore == nil {
		return
	}
	raw, err := json.Marshal(entry)
	if err != nil {
		return
	}
	_ = s.kvStore.Set([]byte(wiktionaryCachePrefix+cacheKey), raw)
}

func buildWiktionaryWebURL(term string) string {
	return wiktionaryWebBase + "/" + url.PathEscape(term) + "#English"
}

func (s *DictionaryService) lookupSingleWord(ctx context.Context, w extractedWord) DictionaryWordResult {
	lower := strings.ToLower(w.Word)
	candidates := make([]string, 0, 2)
	if w.IsProper {
		candidates = append(candidates, w.Word)
		if lower != w.Word {
			candidates = append(candidates, lower)
		}
	} else {
		candidates = append(candidates, lower)
		if lower != w.Word {
			candidates = append(candidates, w.Word)
		}
	}

	res := DictionaryWordResult{
		Word:          w.Word,
		LookupTerm:    candidates[0],
		PosTag:        w.PosTag,
		PosLabel:      w.PosLabel,
		WiktionaryURL: buildWiktionaryWebURL(candidates[0]),
		Entries:       []DictionaryPartOfSpeech{},
	}

	cacheKey := candidates[0]
	if cached, ok := s.readCache(cacheKey); ok {
		slog.Default().With("component", "dictionary").Debug("dictionary cache hit", "word", w.Word, "found", cached.Found)
		res.Cached = true
		res.Found = cached.Found
		if cached.LookupTerm != "" {
			res.LookupTerm = cached.LookupTerm
			res.WiktionaryURL = buildWiktionaryWebURL(cached.LookupTerm)
		}
		res.Entries = reorderEntriesByPOS(cached.Entries, w.PosLabel)
		return res
	}

	var lastErr error
	for _, term := range candidates {
		entries, found, err := s.fetchWiktionaryTerm(ctx, term)
		if err != nil {
			slog.Default().With("component", "dictionary").Warn("wiktionary lookup failed", "term", term, "err", err)
			lastErr = err
			break
		}
		if found && len(entries) > 0 {
			s.writeCache(cacheKey, cachedWiktionaryEntry{
				FetchedAt:  time.Now().UnixMilli(),
				LookupTerm: term,
				Found:      true,
				Entries:    entries,
			})
			res.Found = true
			res.LookupTerm = term
			res.WiktionaryURL = buildWiktionaryWebURL(term)
			res.Entries = reorderEntriesByPOS(entries, w.PosLabel)
			return res
		}
	}

	if lastErr != nil {
		res.Error = lastErr.Error()
		return res
	}

	// Cache negative hits (word absent from English Wiktionary) so repeated selections don't re-hit 404.
	s.writeCache(cacheKey, cachedWiktionaryEntry{
		FetchedAt:  time.Now().UnixMilli(),
		LookupTerm: candidates[0],
		Found:      false,
		Entries:    []DictionaryPartOfSpeech{},
	})
	return res
}

type wiktionaryParsedExample struct {
	Example string `json:"example"`
}

type wiktionaryAPIDefinition struct {
	Definition     string                    `json:"definition"`
	Examples       []string                  `json:"examples"`
	ParsedExamples []wiktionaryParsedExample `json:"parsedExamples"`
}

type wiktionaryAPISection struct {
	PartOfSpeech string                    `json:"partOfSpeech"`
	Language     string                    `json:"language"`
	Definitions  []wiktionaryAPIDefinition `json:"definitions"`
}

var errWiktionaryRateLimited = errors.New("Wiktionary rate limit reached; please try again shortly")

func (s *DictionaryService) fetchWiktionaryTerm(
	ctx context.Context,
	term string,
) ([]DictionaryPartOfSpeech, bool, error) {
	endpoint := s.apiBaseURL + "/" + url.PathEscape(term)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, false, err
	}
	req.Header.Set("User-Agent", wiktionaryUserAgent)
	req.Header.Set("Accept", "application/json; charset=utf-8")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, false, fmt.Errorf("Wiktionary request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		return nil, false, nil
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		return nil, false, errWiktionaryRateLimited
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, false, fmt.Errorf("Wiktionary returned HTTP %d", resp.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, false, fmt.Errorf("failed reading Wiktionary response: %w", err)
	}

	var payload map[string][]wiktionaryAPISection
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, false, fmt.Errorf("failed parsing Wiktionary response: %w", err)
	}

	enSections := payload["en"]
	if len(enSections) == 0 {
		return nil, false, nil
	}

	out := make([]DictionaryPartOfSpeech, 0, len(enSections))
	for _, sec := range enSections {
		defs := make([]DictionaryDefinition, 0, len(sec.Definitions))
		for _, d := range sec.Definitions {
			cleanDef := cleanWiktionaryHTML(d.Definition)
			if cleanDef == "" {
				continue
			}
			examples := make([]string, 0, maxExamplesPerDef)
			if len(d.ParsedExamples) > 0 {
				for _, pe := range d.ParsedExamples {
					if cleanEx := cleanWiktionaryHTML(pe.Example); cleanEx != "" {
						examples = append(examples, cleanEx)
						if len(examples) >= maxExamplesPerDef {
							break
						}
					}
				}
			} else {
				for _, rawEx := range d.Examples {
					if cleanEx := cleanWiktionaryHTML(rawEx); cleanEx != "" {
						examples = append(examples, cleanEx)
						if len(examples) >= maxExamplesPerDef {
							break
						}
					}
				}
			}

			defs = append(defs, DictionaryDefinition{
				Definition: cleanDef,
				Examples:   examples,
			})
			if len(defs) >= maxDefinitionsPerPOS {
				break
			}
		}

		if len(defs) > 0 {
			out = append(out, DictionaryPartOfSpeech{
				PartOfSpeech: strings.TrimSpace(sec.PartOfSpeech),
				Definitions:  defs,
			})
		}
	}

	return out, len(out) > 0, nil
}

// cleanWiktionaryHTML strips Wiktionary HTML markup into normalized plain text.
func cleanWiktionaryHTML(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	doc, err := nethtml.Parse(strings.NewReader("<div>" + trimmed + "</div>"))
	if err != nil {
		return normalizeSpaces(trimmed)
	}
	var b strings.Builder
	var walk func(*nethtml.Node)
	walk = func(n *nethtml.Node) {
		if n.Type == nethtml.ElementNode {
			switch n.Data {
			case "script", "style":
				return
			case "br":
				b.WriteByte(' ')
				return
			}
		}
		if n.Type == nethtml.TextNode {
			b.WriteString(n.Data)
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)
	return normalizeSpaces(b.String())
}

func normalizeSpaces(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	inSpace := false
	for _, r := range strings.TrimSpace(s) {
		if unicode.IsSpace(r) {
			if !inSpace {
				b.WriteByte(' ')
				inSpace = true
			}
		} else {
			b.WriteRune(r)
			inSpace = false
		}
	}
	out := b.String()
	// Clean space before common punctuation left over from stripped HTML nodes
	out = strings.ReplaceAll(out, " ,", ",")
	out = strings.ReplaceAll(out, " .", ".")
	out = strings.ReplaceAll(out, " ;", ";")
	out = strings.ReplaceAll(out, " :", ":")
	out = strings.ReplaceAll(out, "( ", "(")
	out = strings.ReplaceAll(out, " )", ")")
	return strings.TrimSpace(out)
}

func reorderEntriesByPOS(entries []DictionaryPartOfSpeech, expectedLabel string) []DictionaryPartOfSpeech {
	if len(entries) <= 1 || expectedLabel == "" {
		out := make([]DictionaryPartOfSpeech, len(entries))
		copy(out, entries)
		return out
	}
	target := strings.ToLower(expectedLabel)
	matched := make([]DictionaryPartOfSpeech, 0, len(entries))
	rest := make([]DictionaryPartOfSpeech, 0, len(entries))
	for _, entry := range entries {
		posLower := strings.ToLower(entry.PartOfSpeech)
		if posLower == target || (target == "proper noun" && posLower == "noun") {
			matched = append(matched, entry)
		} else {
			rest = append(rest, entry)
		}
	}
	return append(matched, rest...)
}
