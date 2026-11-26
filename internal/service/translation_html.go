package service

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"html"
	"strings"
	"unicode"

	nethtml "golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// TranslationBlock represents a single structural unit extracted from a chapter or EPUB section.
type TranslationBlock struct {
	Index          int    `json:"index"`
	Tag            string `json:"tag"`
	OriginalText   string `json:"originalText"`
	OriginalHTML   string `json:"originalHtml"`
	TranslatedText string `json:"translatedText"`
	Translatable   bool   `json:"translatable"`
}

var chineseTargetNames = map[string]string{
	"chinese": "中文",
	"simplified chinese": "中文",
	"zh": "中文",
	"中文": "中文",
	"traditional chinese": "繁体中文",
	"zh-tr": "繁体中文",
	"繁体中文": "繁体中文",
	"cantonese": "粤语",
	"yue": "粤语",
	"粤语": "粤语",
}

// FormatHyMT3Prompt formats a translation instruction matching Tencent's official Hy-MT3 prompt templates.
func FormatHyMT3Prompt(sourceText string, targetLang string) string {
	lang := strings.TrimSpace(targetLang)
	if lang == "" {
		lang = "English"
	}
	if zhName, ok := chineseTargetNames[strings.ToLower(lang)]; ok {
		return "将以下文本翻译为 " + zhName + "，注意只需要输出翻译后的结果，不要额外解释：\n\n" + sourceText
	}
	return "Translate the following text into " + lang + ". Note that you should only output the translated result without any additional explanation:\n\n" + sourceText
}

const (
	// Hunyuan / Hy-MT3 special tokens intentionally use U+FF5C (fullwidth vertical line)
	// and U+2581 (lower one-eighth block) in the GGUF tokenizer vocabulary.
	hyMT3ChatPrefix = "<\uff5chy_begin\u2581of\u2581sentence\uff5c><\uff5chy_User\uff5c>"
	hyMT3ChatSuffix = "<\uff5chy_Assistant\uff5c>"
)

// WrapHyMT3ChatPrompt wraps a user prompt with the verified Hy-MT3-1.8B-GGUF chat_template tokens (no system prompt).
func WrapHyMT3ChatPrompt(userPrompt string) string {
	return hyMT3ChatPrefix + userPrompt + hyMT3ChatSuffix
}

// SanitizeLangSlug converts a target language display name into a filesystem-safe directory slug.
func SanitizeLangSlug(lang string) string {
	trimmed := strings.ToLower(strings.TrimSpace(lang))
	if trimmed == "" {
		return "english"
	}
	var b strings.Builder
	lastDash := false
	for _, r := range trimmed {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
			lastDash = false
		} else if !lastDash && b.Len() > 0 {
			b.WriteByte('-')
			lastDash = true
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		sum := sha256.Sum256([]byte(trimmed))
		return hex.EncodeToString(sum[:6])
	}
	return out
}

// HashSourceString computes a stable SHA-256 hex digest for cache validation.
func HashSourceString(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// HashParagraphs computes a deterministic SHA-256 hex digest across an ordered slice of paragraph strings.
func HashParagraphs(paragraphs []string) string {
	h := sha256.New()
	for i, p := range paragraphs {
		if i > 0 {
			_, _ = h.Write([]byte{0})
		}
		_, _ = h.Write([]byte(p))
	}
	return hex.EncodeToString(h.Sum(nil))
}

func isLeafBlockTag(tag string) bool {
	switch tag {
	case "p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "figcaption", "dd", "dt", "pre":
		return true
	default:
		return false
	}
}

func isContainerBlockTag(tag string) bool {
	switch tag {
	case "div", "section", "article", "main", "header", "footer", "aside", "ul", "ol", "dl", "figure", "body":
		return true
	default:
		return false
	}
}

func containsBlockDescendant(n *nethtml.Node) bool {
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if c.Type == nethtml.ElementNode {
			tag := strings.ToLower(c.Data)
			if isLeafBlockTag(tag) || isContainerBlockTag(tag) || tag == "table" || tag == "hr" {
				return true
			}
			if containsBlockDescendant(c) {
				return true
			}
		}
	}
	return false
}

func containsImageDescendant(n *nethtml.Node) bool {
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if c.Type == nethtml.ElementNode {
			tag := strings.ToLower(c.Data)
			if tag == "img" || tag == "svg" {
				return true
			}
			if containsImageDescendant(c) {
				return true
			}
		}
	}
	return false
}

func renderNodeHTML(n *nethtml.Node) string {
	var buf bytes.Buffer
	_ = nethtml.Render(&buf, n)
	return buf.String()
}

func extractNormalizedText(n *nethtml.Node) string {
	var b strings.Builder
	var walk func(cur *nethtml.Node)
	walk = func(cur *nethtml.Node) {
		switch cur.Type {
		case nethtml.TextNode:
			b.WriteString(cur.Data)
		case nethtml.ElementNode:
			tag := strings.ToLower(cur.Data)
			if tag == "script" || tag == "style" || tag == "noscript" {
				return
			}
			if tag == "br" {
				b.WriteByte('\n')
				return
			}
			for c := cur.FirstChild; c != nil; c = c.NextSibling {
				walk(c)
			}
		}
	}
	walk(n)
	return normalizeBlockText(b.String())
}

func normalizeBlockText(raw string) string {
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	cleaned := make([]string, 0, len(lines))
	for _, line := range lines {
		fields := strings.Fields(line)
		if len(fields) > 0 {
			cleaned = append(cleaned, strings.Join(fields, " "))
		}
	}
	return strings.Join(cleaned, "\n")
}

// ExtractTranslatableBlocks parses sanitized chapter HTML into ordered blocks suitable for
// paragraph-by-paragraph translation while preserving semantic tags and non-text media (e.g. images).
func ExtractTranslatableBlocks(htmlStr string) []TranslationBlock {
	trimmed := strings.TrimSpace(htmlStr)
	if trimmed == "" {
		return []TranslationBlock{}
	}

	bodyCtx := &nethtml.Node{
		Type:     nethtml.ElementNode,
		DataAtom: atom.Body,
		Data:     "body",
	}
	nodes, err := nethtml.ParseFragment(strings.NewReader(trimmed), bodyCtx)
	if err != nil {
		return fallbackPlainTextBlocks(trimmed)
	}

	var blocks []TranslationBlock
	var inlineBuf strings.Builder
	var inlineHTML bytes.Buffer

	flushInline := func() {
		text := normalizeBlockText(inlineBuf.String())
		rawHTML := strings.TrimSpace(inlineHTML.String())
		inlineBuf.Reset()
		inlineHTML.Reset()
		if text == "" {
			return
		}
		if rawHTML == "" {
			rawHTML = "<p>" + html.EscapeString(text) + "</p>"
		} else {
			rawHTML = "<p>" + rawHTML + "</p>"
		}
		blocks = append(blocks, TranslationBlock{
			Index:        len(blocks),
			Tag:          "p",
			OriginalText: text,
			OriginalHTML: rawHTML,
			Translatable: true,
		})
	}

	var walkNode func(cur *nethtml.Node)
	walkNode = func(cur *nethtml.Node) {
		switch cur.Type {
		case nethtml.TextNode:
			if strings.TrimSpace(cur.Data) != "" {
				inlineBuf.WriteString(cur.Data)
				inlineHTML.WriteString(html.EscapeString(cur.Data))
			}
		case nethtml.ElementNode:
			tag := strings.ToLower(cur.Data)
			if tag == "script" || tag == "style" || tag == "noscript" {
				return
			}
			if tag == "br" {
				flushInline()
				return
			}
			if tag == "hr" || tag == "img" || tag == "svg" {
				flushInline()
				blocks = append(blocks, TranslationBlock{
					Index:        len(blocks),
					Tag:          tag,
					OriginalHTML: renderNodeHTML(cur),
					Translatable: false,
				})
				return
			}
			if isLeafBlockTag(tag) {
				flushInline()
				if containsBlockDescendant(cur) {
					for c := cur.FirstChild; c != nil; c = c.NextSibling {
						walkNode(c)
					}
					flushInline()
					return
				}
				text := extractNormalizedText(cur)
				if text != "" {
					blocks = append(blocks, TranslationBlock{
						Index:        len(blocks),
						Tag:          tag,
						OriginalText: text,
						OriginalHTML: renderNodeHTML(cur),
						Translatable: true,
					})
				} else if containsImageDescendant(cur) {
					blocks = append(blocks, TranslationBlock{
						Index:        len(blocks),
						Tag:          tag,
						OriginalHTML: renderNodeHTML(cur),
						Translatable: false,
					})
				}
				return
			}
			if isContainerBlockTag(tag) || tag == "table" {
				flushInline()
				if containsBlockDescendant(cur) {
					for c := cur.FirstChild; c != nil; c = c.NextSibling {
						walkNode(c)
					}
					flushInline()
					return
				}
				text := extractNormalizedText(cur)
				if text != "" {
					blocks = append(blocks, TranslationBlock{
						Index:        len(blocks),
						Tag:          "p",
						OriginalText: text,
						OriginalHTML: "<p>" + html.EscapeString(text) + "</p>",
						Translatable: true,
					})
				} else if containsImageDescendant(cur) {
					blocks = append(blocks, TranslationBlock{
						Index:        len(blocks),
						Tag:          tag,
						OriginalHTML: renderNodeHTML(cur),
						Translatable: false,
					})
				}
				return
			}

			// Inline element (em, strong, span, a, i, b, etc.)
			if containsImageDescendant(cur) && extractNormalizedText(cur) == "" {
				flushInline()
				blocks = append(blocks, TranslationBlock{
					Index:        len(blocks),
					Tag:          "div",
					OriginalHTML: renderNodeHTML(cur),
					Translatable: false,
				})
				return
			}
			text := extractNormalizedText(cur)
			if text != "" {
				if inlineBuf.Len() > 0 && !strings.HasSuffix(inlineBuf.String(), " ") {
					inlineBuf.WriteByte(' ')
				}
				inlineBuf.WriteString(text)
				inlineHTML.WriteString(renderNodeHTML(cur))
			}
		}
	}

	for _, n := range nodes {
		walkNode(n)
	}
	flushInline()

	hasTranslatable := false
	for _, b := range blocks {
		if b.Translatable {
			hasTranslatable = true
			break
		}
	}
	if !hasTranslatable && len(blocks) == 0 {
		return fallbackPlainTextBlocks(trimmed)
	}
	for i := range blocks {
		blocks[i].Index = i
	}
	return blocks
}

func fallbackPlainTextBlocks(raw string) []TranslationBlock {
	parts := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n\n")
	blocks := make([]TranslationBlock, 0, len(parts))
	for _, part := range parts {
		text := normalizeBlockText(part)
		if text == "" {
			continue
		}
		blocks = append(blocks, TranslationBlock{
			Index:        len(blocks),
			Tag:          "p",
			OriginalText: text,
			OriginalHTML: "<p>" + html.EscapeString(text) + "</p>",
			Translatable: true,
		})
	}
	return blocks
}

func safeRenderTag(tag string) string {
	switch strings.ToLower(strings.TrimSpace(tag)) {
	case "h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "blockquote", "figcaption", "dd", "dt", "pre":
		return strings.ToLower(strings.TrimSpace(tag))
	default:
		return "p"
	}
}

func formatEscapedLines(text string) string {
	escaped := html.EscapeString(strings.TrimSpace(text))
	return strings.ReplaceAll(escaped, "\n", "<br/>")
}

// RenderTranslatedBlocksHTML renders translated blocks into safe chapter HTML (either translated-only or bilingual).
func RenderTranslatedBlocksHTML(blocks []TranslationBlock, bilingual bool) string {
	var b strings.Builder
	for _, blk := range blocks {
		if !blk.Translatable {
			if blk.OriginalHTML != "" {
				b.WriteString(blk.OriginalHTML)
				b.WriteByte('\n')
			}
			continue
		}

		tag := safeRenderTag(blk.Tag)
		tr := strings.TrimSpace(blk.TranslatedText)
		if tr == "" {
			// Not yet translated (e.g. partial streaming); show original as placeholder
			if blk.OriginalHTML != "" {
				b.WriteString(blk.OriginalHTML)
			} else {
				b.WriteString("<")
				b.WriteString(tag)
				b.WriteString(">")
				b.WriteString(formatEscapedLines(blk.OriginalText))
				b.WriteString("</")
				b.WriteString(tag);b.WriteString(">")
			}
			b.WriteByte('\n')
			continue
		}

		if bilingual {
			b.WriteString(`<div class="theia-bilingual-pair">`)
			b.WriteString(`<`)
			b.WriteString(tag)
			b.WriteString(` class="theia-bilingual-orig">`)
			b.WriteString(formatEscapedLines(blk.OriginalText))
			b.WriteString(`</`)
			b.WriteString(tag)
			b.WriteString(`>`)
			b.WriteString(`<`)
			b.WriteString(tag)
			b.WriteString(` class="theia-bilingual-tr">`)
			b.WriteString(formatEscapedLines(tr))
			b.WriteString(`</`)
			b.WriteString(tag)
			b.WriteString(`>`)
			b.WriteString("</div>\n")
		} else {
			b.WriteString(`<`)
			b.WriteString(tag)
			b.WriteString(`>`)
			b.WriteString(formatEscapedLines(tr))
			b.WriteString(`</`)
			b.WriteString(tag)
			b.WriteString(`>`)
			b.WriteString("\n")
		}
	}
	return b.String()
}
