package service

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func dictJSONResponse(status int, payload any) *http.Response {
	var buf bytes.Buffer
	if payload != nil {
		_ = json.NewEncoder(&buf).Encode(payload)
	}
	return &http.Response{
		StatusCode: status,
		Header:     http.Header{"Content-Type": []string{"application/json"}},
		Body:       io.NopCloser(&buf),
	}
}

func TestDictionaryService_ExtractAndLookupOffline(t *testing.T) {
	var reqCount atomic.Int32
	var gotUserAgent atomic.Value

	client := &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			reqCount.Add(1)
			gotUserAgent.Store(r.Header.Get("User-Agent"))

			term := strings.TrimPrefix(r.URL.Path, "/")
			switch term {
			case "running":
				return dictJSONResponse(http.StatusOK, map[string]any{
					"en": []map[string]any{
						{
							"partOfSpeech": "Noun",
							"language":     "English",
							"definitions": []map[string]any{
								{"definition": "The action of the verb <a href=\"/wiki/run\">run</a>."},
							},
						},
						{
							"partOfSpeech": "Verb",
							"language":     "English",
							"definitions": []map[string]any{
								{
									"definition": "<i>present participle of</i> <a href=\"/wiki/run\">run</a>.",
									"parsedExamples": []map[string]any{
										{"example": "She was <b>running</b> down the lane."},
									},
								},
							},
						},
					},
				}), nil
			case "London":
				return dictJSONResponse(http.StatusOK, map[string]any{
					"en": []map[string]any{
						{
							"partOfSpeech": "Proper noun",
							"language":     "English",
							"definitions": []map[string]any{
								{"definition": "The capital city of the United Kingdom."},
							},
						},
					},
				}), nil
			case "arbiter":
				return dictJSONResponse(http.StatusOK, map[string]any{
					"en": []map[string]any{
						{
							"partOfSpeech": "Noun",
							"language":     "English",
							"definitions": []map[string]any{
								{
									"definition": "A person appointed to <a href=\"/wiki/settle\">settle</a> a dispute.",
									"examples":   []string{"He acted as an <i>arbiter</i>."},
								},
							},
						},
					},
				}), nil
			default:
				return dictJSONResponse(http.StatusNotFound, nil), nil
			}
		}),
	}

	kv, err := NewKVStore(filepath.Join(t.TempDir(), "kv.sqlite"))
	if err != nil {
		t.Fatalf("failed to open temp KVStore: %v", err)
	}
	defer kv.Close()

	svc := newDictionaryServiceWithEndpoint(kv, "https://wiktionary.test", client)

	// Includes curly apostrophe, punctuation, duplicate word ("arbiter"), proper noun ("London"), and unknown word ("xyzzy")
	res, err := svc.LookupEnglishText(`“Running,” the arbiter’s arbiter didn’t visit London or xyzzy!`)
	if err != nil {
		t.Fatalf("LookupEnglishText failed: %v", err)
	}

	if ua, _ := gotUserAgent.Load().(string); !strings.Contains(ua, "TheiaReader") {
		t.Errorf("expected descriptive User-Agent header, got %q", ua)
	}

	// Verify clitics ('s, n't) and punctuation were filtered out and duplicates removed
	byWord := make(map[string]DictionaryWordResult, len(res.Words))
	for _, w := range res.Words {
		if w.Word == "'s" || w.Word == "n't" || w.Word == "," || w.Word == "!" {
			t.Errorf("unexpected clitic/punctuation token in results: %q", w.Word)
		}
		byWord[strings.ToLower(w.Word)] = w
	}

	running, ok := byWord["running"]
	if !ok || !running.Found {
		t.Fatalf("expected 'running' to be found via lowercase fallback, got %+v", running)
	}
	if running.LookupTerm != "running" {
		t.Errorf("expected running lookupTerm 'running', got %q", running.LookupTerm)
	}
	if strings.Contains(running.Entries[0].Definitions[0].Definition, "<") {
		t.Errorf("expected stripped plain-text definition, got %q", running.Entries[0].Definitions[0].Definition)
	}

	arbiter, ok := byWord["arbiter"]
	if !ok || !arbiter.Found {
		t.Fatalf("expected 'arbiter' to be found, got %+v", arbiter)
	}
	if want := "A person appointed to settle a dispute."; arbiter.Entries[0].Definitions[0].Definition != want {
		t.Errorf("arbiter definition = %q, want %q", arbiter.Entries[0].Definitions[0].Definition, want)
	}
	if len(arbiter.Entries[0].Definitions[0].Examples) != 1 || arbiter.Entries[0].Definitions[0].Examples[0] != "He acted as an arbiter." {
		t.Errorf("unexpected arbiter examples: %+v", arbiter.Entries[0].Definitions[0].Examples)
	}

	london, ok := byWord["london"]
	if !ok || !london.Found || london.LookupTerm != "London" {
		t.Fatalf("expected proper noun 'London' exact-case lookup, got %+v", london)
	}

	xyzzy, ok := byWord["xyzzy"]
	if !ok || xyzzy.Found {
		t.Fatalf("expected 'xyzzy' to be not found without error, got %+v", xyzzy)
	}

	// Second identical lookup must be served 100% from KVStore cache with zero new HTTP requests
	reqsBefore := reqCount.Load()
	cachedRes, err := svc.LookupEnglishText("arbiter London")
	if err != nil {
		t.Fatalf("cached LookupEnglishText failed: %v", err)
	}
	if reqCount.Load() != reqsBefore {
		t.Errorf("expected 0 HTTP requests on cached lookup, got %d new requests", reqCount.Load()-reqsBefore)
	}
	for _, w := range cachedRes.Words {
		if !w.Cached {
			t.Errorf("expected word %q to be marked cached=true", w.Word)
		}
	}
}

func TestDictionaryService_WordCapAndPOSOrdering(t *testing.T) {
	client := &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			term := strings.TrimPrefix(r.URL.Path, "/")
			if term == "lead" {
				return dictJSONResponse(http.StatusOK, map[string]any{
					"en": []map[string]any{
						{
							"partOfSpeech": "Noun",
							"definitions":  []map[string]any{{"definition": "A heavy metal."}},
						},
						{
							"partOfSpeech": "Verb",
							"definitions":  []map[string]any{{"definition": "To guide or direct."}},
						},
					},
				}), nil
			}
			return dictJSONResponse(http.StatusNotFound, nil), nil
		}),
	}

	svc := newDictionaryServiceWithEndpoint(nil, "https://wiktionary.test", client)

	// POS ordering: "They will lead the group" tags "lead" as VB -> Verb should be sorted first
	res, err := svc.LookupEnglishText("They will lead the group.")
	if err != nil {
		t.Fatalf("LookupEnglishText failed: %v", err)
	}
	var leadRes *DictionaryWordResult
	for i := range res.Words {
		if strings.EqualFold(res.Words[i].Word, "lead") {
			leadRes = &res.Words[i]
			break
		}
	}
	if leadRes == nil || !leadRes.Found || len(leadRes.Entries) < 2 {
		t.Fatalf("expected 'lead' with 2 POS entries, got %+v", leadRes)
	}
	if leadRes.Entries[0].PartOfSpeech != "Verb" {
		t.Errorf("expected contextual Verb section sorted first for 'They will lead', got %q (posTag=%q)", leadRes.Entries[0].PartOfSpeech, leadRes.PosTag)
	}

	// Verify 15-word cap on long selection
	longText := "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo"
	capped, err := svc.LookupEnglishText(longText)
	if err != nil {
		t.Fatalf("long LookupEnglishText failed: %v", err)
	}
	if !capped.Truncated || capped.TotalWords != 18 || len(capped.Words) != maxDictionaryWords {
		t.Errorf("expected truncated=true total=18 words=%d, got truncated=%v total=%d words=%d", maxDictionaryWords, capped.Truncated, capped.TotalWords, len(capped.Words))
	}
}
