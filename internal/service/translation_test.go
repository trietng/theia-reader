package service

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"

	"github.com/hybridgroup/yzma/pkg/download"
)

func writeFakeGGUF(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatalf("mkdir failed: %v", err)
	}
	payload := append([]byte("GGUF"), make([]byte, 32)...)
	if err := os.WriteFile(path, payload, 0644); err != nil {
		t.Fatalf("write fake GGUF failed: %v", err)
	}
}

func writeFakeLlamaLib(t *testing.T, libDir string) {
	t.Helper()
	if err := os.MkdirAll(libDir, 0755); err != nil {
		t.Fatalf("mkdir libDir failed: %v", err)
	}
	libPath := filepath.Join(libDir, download.LibraryName(runtime.GOOS))
	if err := os.WriteFile(libPath, []byte("stub"), 0644); err != nil {
		t.Fatalf("write stub library failed: %v", err)
	}
}

func newTestTranslationEnv(t *testing.T) (*LLMRuntimeService, *TranslationService, *ConfigService, *BookshelfService, *OnlineSourcesService) {
	t.Helper()
	root := t.TempDir()
	cfgSvc, err := NewConfigServiceWithDir(filepath.Join(root, "config"))
	if err != nil {
		t.Fatalf("NewConfigServiceWithDir failed: %v", err)
	}
	bsSvc, err := NewBookshelfServiceWithPath(filepath.Join(root, "library.db"))
	if err != nil {
		t.Fatalf("NewBookshelfServiceWithPath failed: %v", err)
	}
	t.Cleanup(func() { _ = bsSvc.Close() })

	onlineSvc, err := NewOnlineSourcesServiceWithDirAndBookshelf(filepath.Join(root, "lnreader"), bsSvc, nil, cfgSvc)
	if err != nil {
		t.Fatalf("NewOnlineSourcesServiceWithDirAndBookshelf failed: %v", err)
	}

	llmSvc, err := NewLLMRuntimeServiceWithDir(filepath.Join(root, "llm"), cfgSvc)
	if err != nil {
		t.Fatalf("NewLLMRuntimeServiceWithDir failed: %v", err)
	}
	llmSvc.detectBackendsFn = func() []string { return []string{"cpu", "vulkan"} }
	t.Cleanup(func() { llmSvc.Close() })

	trSvc, err := NewTranslationServiceWithDeps(llmSvc, cfgSvc, bsSvc, onlineSvc)
	if err != nil {
		t.Fatalf("NewTranslationServiceWithDeps failed: %v", err)
	}
	t.Cleanup(func() { trSvc.Close() })

	return llmSvc, trSvc, cfgSvc, bsSvc, onlineSvc
}

func TestTranslationPromptsAndWrapper(t *testing.T) {
	enPrompt := FormatHyMT3Prompt("你好世界", "English")
	if !strings.Contains(enPrompt, "Translate the following text into English") || !strings.Contains(enPrompt, "你好世界") {
		t.Fatalf("unexpected English prompt: %q", enPrompt)
	}

	zhPrompt := FormatHyMT3Prompt("Hello world", "Chinese")
	if !strings.Contains(zhPrompt, "将以下文本翻译为 中文") || !strings.Contains(zhPrompt, "Hello world") {
		t.Fatalf("unexpected Chinese prompt: %q", zhPrompt)
	}

	wrapped := WrapHyMT3ChatPrompt(enPrompt)
	if !strings.HasPrefix(wrapped, "<\uff5chy_begin\u2581of\u2581sentence\uff5c><\uff5chy_User\uff5c>") || !strings.HasSuffix(wrapped, "<\uff5chy_Assistant\uff5c>") {
		t.Fatalf("unexpected wrapped chat prompt: %q", wrapped)
	}
}

func TestExtractAndRenderBlocksHTML(t *testing.T) {
	src := `<h2>Chapter 1</h2><p>First <em>paragraph</em>.</p><img src="art.jpg" alt="scene"/><p>Second paragraph.</p>`
	blocks := ExtractTranslatableBlocks(src)

	if len(blocks) != 4 {
		t.Fatalf("expected 4 blocks (h2, p, img, p), got %d: %+v", len(blocks), blocks)
	}
	if !blocks[0].Translatable || blocks[0].Tag != "h2" || blocks[0].OriginalText != "Chapter 1" {
		t.Errorf("unexpected block 0: %+v", blocks[0])
	}
	if !blocks[1].Translatable || blocks[1].Tag != "p" || blocks[1].OriginalText != "First paragraph." {
		t.Errorf("unexpected block 1: %+v", blocks[1])
	}
	if blocks[2].Translatable || blocks[2].Tag != "img" || !strings.Contains(blocks[2].OriginalHTML, "art.jpg") {
		t.Errorf("unexpected img block 2: %+v", blocks[2])
	}
	if !blocks[3].Translatable || blocks[3].OriginalText != "Second paragraph." {
		t.Errorf("unexpected block 3: %+v", blocks[3])
	}

	blocks[0].TranslatedText = "第一章"
	blocks[1].TranslatedText = "第一段。"
	blocks[3].TranslatedText = "第二段。"

	trHTML := RenderTranslatedBlocksHTML(blocks, false)
	if !strings.Contains(trHTML, "<h2>第一章</h2>") || !strings.Contains(trHTML, "<p>第一段。</p>") || !strings.Contains(trHTML, "art.jpg") {
		t.Fatalf("unexpected translated HTML: %s", trHTML)
	}

	biHTML := RenderTranslatedBlocksHTML(blocks, true)
	if !strings.Contains(biHTML, "theia-bilingual-pair") || !strings.Contains(biHTML, "First paragraph.") || !strings.Contains(biHTML, "第一段。") {
		t.Fatalf("unexpected bilingual HTML: %s", biHTML)
	}
}

func TestTranslationReadinessAndCustomModelPrecedence(t *testing.T) {
	llmSvc, trSvc, cfgSvc, _, _ := newTestTranslationEnv(t)

	// Initially neither runtime nor model is installed.
	status := trSvc.GetTranslationStatus()
	if status.Ready || status.Runtime.Installed || status.Model.Ready {
		t.Fatalf("expected unready initial status, got %+v", status)
	}

	// ValidateCustomGGUFPath rejects missing and non-GGUF files.
	if res := llmSvc.ValidateCustomGGUFPath(filepath.Join(t.TempDir(), "missing.gguf")); res.Valid {
		t.Fatalf("expected missing file to fail validation")
	}
	badFile := filepath.Join(t.TempDir(), "bad.gguf")
	_ = os.WriteFile(badFile, []byte("NOTG1234"), 0644)
	if res := llmSvc.ValidateCustomGGUFPath(badFile); res.Valid {
		t.Fatalf("expected non-GGUF magic header to fail validation")
	}

	// Install fake runtime + fake managed Q4_K_M model via hooks (offline).
	llmSvc.installRuntimeFn = func(ctx context.Context, libDir string, backend string) error {
		writeFakeLlamaLib(t, libDir)
		return nil
	}
	trSvc.downloadModelFn = func(ctx context.Context, destPath string) error {
		writeFakeGGUF(t, destPath)
		return nil
	}

	rt, err := llmSvc.InstallRuntime("vulkan")
	if err != nil || !rt.Installed {
		t.Fatalf("InstallRuntime failed: %v, res=%+v", err, rt)
	}
	mdl, err := trSvc.DownloadTranslationModel()
	if err != nil || !mdl.Ready || mdl.Source != "managed" {
		t.Fatalf("DownloadTranslationModel failed: %v, res=%+v", err, mdl)
	}

	status = trSvc.GetTranslationStatus()
	if !status.Ready || status.Model.Source != "managed" {
		t.Fatalf("expected ready managed status, got %+v", status)
	}

	// Custom model overrides managed model when valid.
	customPath := filepath.Join(t.TempDir(), "my-custom.gguf")
	writeFakeGGUF(t, customPath)
	cfg := cfgSvc.GetConfigData().Translation
	cfg.CustomModelPath = customPath
	if err := cfgSvc.SetTranslationConfig(cfg); err != nil {
		t.Fatalf("SetTranslationConfig failed: %v", err)
	}

	mdl = trSvc.CheckTranslationModel()
	if !mdl.Ready || mdl.Source != "custom" || mdl.ModelName != "my-custom.gguf" || !mdl.CustomModelValid {
		t.Fatalf("expected custom model precedence, got %+v", mdl)
	}

	// Invalid custom model surfaces error instead of silently falling back.
	cfg.CustomModelPath = badFile
	_ = cfgSvc.SetTranslationConfig(cfg)
	mdl = trSvc.CheckTranslationModel()
	if mdl.Ready || mdl.CustomModelValid || mdl.CustomModelError == "" {
		t.Fatalf("expected invalid custom model error, got %+v", mdl)
	}

	// Clearing custom path falls back to managed model; deleting managed model sets Ready=false.
	cfg.CustomModelPath = ""
	_ = cfgSvc.SetTranslationConfig(cfg)
	if mdl, err := trSvc.DeleteManagedTranslationModel(); err != nil || mdl.Ready || mdl.ManagedInstalled {
		t.Fatalf("DeleteManagedTranslationModel failed: err=%v, res=%+v", err, mdl)
	}
}

func TestTranslateOnlineChapterAndSectionCaching(t *testing.T) {
	_, trSvc, _, bsSvc, onlineSvc := newTestTranslationEnv(t)

	// Setup a shelf and imported online novel with 1 cached chapter.
	shelf, err := bsSvc.CreateBookshelf("Webnovels")
	if err != nil {
		t.Fatalf("CreateBookshelf failed: %v", err)
	}
	book, err := onlineSvc.ImportOnlineNovel(ImportOnlineNovelRequest{
		ShelfID:   shelf.ID,
		PluginID:  "demo",
		NovelPath: "/novel/1",
		Title:     "Test Novel",
		Author:    "Author",
		Chapters: []OnlineChapter{
			{Name: "Ch 1", Path: "/ch/1", ChapterNumber: 1},
		},
	})
	if err != nil {
		t.Fatalf("ImportOnlineNovel failed: %v", err)
	}

	// Write a cached chapter JSON directly (no CLI call needed).
	novelDir, _, err := onlineSvc.resolveNovelDirAndPlaylist(book.ID)
	if err != nil {
		t.Fatalf("resolveNovelDirAndPlaylist failed: %v", err)
	}
	chRel := chapterCacheRelPath("/ch/1")
	chAbs, err := resolveWithinDir(novelDir, chRel)
	if err != nil {
		t.Fatalf("resolveWithinDir failed: %v", err)
	}
	if err := writeJSONAtomic(chAbs, storedChapterFile{
		Name:        "Ch 1",
		Path:        "/ch/1",
		ContentHTML: "<p>Hello world</p><p>Second line</p>",
		FetchedAt:   1000,
	}); err != nil {
		t.Fatalf("write chapter cache failed: %v", err)
	}

	// Without runtime/model or mock hook, TranslateOnlineChapter returns TRANSLATION_NOT_READY.
	unreadyRes, err := trSvc.TranslateOnlineChapter(book.ID, "/ch/1", "Japanese", false)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if unreadyRes.ErrorCode != "TRANSLATION_NOT_READY" {
		t.Fatalf("expected TRANSLATION_NOT_READY, got %+v", unreadyRes)
	}

	// Inject offline mock translator & event collector.
	var mu sync.Mutex
	calls := 0
	var events []TranslationChapterProgress
	AttachTranslationEventEmitter(trSvc, func(name string, data any) {
		if name == EventTranslationChapterProgress {
			if p, ok := data.(TranslationChapterProgress); ok {
				mu.Lock()
				events = append(events, p)
				mu.Unlock()
			}
		}
	})
	trSvc.translateBlockFn = func(ctx context.Context, text string, targetLang string) (string, error) {
		mu.Lock()
		calls++
		mu.Unlock()
		return "[" + targetLang + "] " + text, nil
	}

	// First translation executes mock and caches on disk.
	res, err := trSvc.TranslateOnlineChapter(book.ID, "/ch/1", "Japanese", false)
	if err != nil || res.Error != "" {
		t.Fatalf("TranslateOnlineChapter failed: err=%v, res=%+v", err, res)
	}
	if calls != 2 || len(events) != 2 {
		t.Fatalf("expected 2 translated blocks & 2 progress events, got calls=%d events=%d", calls, len(events))
	}
	if !strings.Contains(res.TranslatedHTML, "[Japanese] Hello world") {
		t.Fatalf("unexpected TranslatedHTML: %s", res.TranslatedHTML)
	}

	// Second call hits disk cache without invoking translateBlockFn.
	res2, err := trSvc.TranslateOnlineChapter(book.ID, "/ch/1", "Japanese", false)
	if err != nil || !res2.Cached || calls != 2 {
		t.Fatalf("expected cache hit with calls=2, got cached=%v calls=%d err=%v", res2.Cached, calls, err)
	}

	// Updating source chapter HTML invalidates cache automatically.
	_ = writeJSONAtomic(chAbs, storedChapterFile{
		Name:        "Ch 1",
		Path:        "/ch/1",
		ContentHTML: "<p>Updated text</p>",
		FetchedAt:   2000,
	})
	res3, err := trSvc.TranslateOnlineChapter(book.ID, "/ch/1", "Japanese", false)
	if err != nil || res3.Cached || calls != 3 || !strings.Contains(res3.TranslatedHTML, "[Japanese] Updated text") {
		t.Fatalf("expected cache invalidation on source HTML change, got cached=%v calls=%d html=%s", res3.Cached, calls, res3.TranslatedHTML)
	}

	// EPUB section paragraph translation + cache hit + standalone (empty bookID) mode.
	secRes, err := trSvc.TranslateSectionParagraphs(book.ID, "epub-sec-0", "French", []string{"One", "Two"}, false)
	if err != nil || secRes.Error != "" || len(secRes.Blocks) != 2 || secRes.Blocks[0].TranslatedText != "[French] One" {
		t.Fatalf("TranslateSectionParagraphs failed: err=%v res=%+v", err, secRes)
	}
	secCached, err := trSvc.GetCachedSectionTranslation(book.ID, "epub-sec-0", "French", []string{"One", "Two"})
	if err != nil || !secCached.Cached {
		t.Fatalf("expected EPUB section cache hit, got %+v err=%v", secCached, err)
	}

	// Standalone EPUB (empty bookID) still translates cleanly without touching disk cache.
	standalone, err := trSvc.TranslateSectionParagraphs("", "adhoc-0", "Spanish", []string{"Hola"}, false)
	if err != nil || standalone.Error != "" || standalone.Blocks[0].TranslatedText != "[Spanish] Hola" {
		t.Fatalf("standalone TranslateSectionParagraphs failed: err=%v res=%+v", err, standalone)
	}

	// CountBookTranslations reflects both the Japanese chapter and French section translations (2 files).
	count, err := trSvc.CountBookTranslations(book.ID)
	if err != nil || count != 2 {
		t.Fatalf("expected 2 cached translations, got count=%d err=%v", count, err)
	}

	// DeleteChapterTranslation clears only the targeted language/section.
	if err := trSvc.DeleteChapterTranslation(book.ID, "/ch/1", "Japanese"); err != nil {
		t.Fatalf("DeleteChapterTranslation failed: %v", err)
	}
	countAfterSingle, err := trSvc.CountBookTranslations(book.ID)
	if err != nil || countAfterSingle != 1 {
		t.Fatalf("expected 1 cached translation after deleting single chapter, got %d err=%v", countAfterSingle, err)
	}

	// DeleteAllBookTranslations clears all remaining cached translations for the book.
	removed, err := trSvc.DeleteAllBookTranslations(book.ID)
	if err != nil || removed != 1 {
		t.Fatalf("expected DeleteAllBookTranslations to remove 1 file, got removed=%d err=%v", removed, err)
	}
	countAfterAll, err := trSvc.CountBookTranslations(book.ID)
	if err != nil || countAfterAll != 0 {
		t.Fatalf("expected 0 cached translations after DeleteAllBookTranslations, got %d err=%v", countAfterAll, err)
	}
}

func TestTranslationService_ModelStateEvent(t *testing.T) {
	tmp := t.TempDir()
	cs, err := NewConfigServiceWithDir(tmp)
	if err != nil {
		t.Fatalf("NewConfigServiceWithDir: %v", err)
	}
	llmSvc, err := NewLLMRuntimeServiceWithDir(filepath.Join(tmp, "llm"), cs)
	if err != nil {
		t.Fatalf("NewLLMRuntimeServiceWithDir: %v", err)
	}
	defer llmSvc.Close()

	trSvc, err := NewTranslationServiceWithDeps(llmSvc, cs, nil, nil)
	if err != nil {
		t.Fatalf("NewTranslationServiceWithDeps: %v", err)
	}
	defer trSvc.Close()

	var events []LLMModelStateEvent
	var mu sync.Mutex
	AttachLLMEventEmitter(llmSvc, func(name string, data any) {
		if name == EventLLMModelState {
			if ev, ok := data.(LLMModelStateEvent); ok {
				mu.Lock()
				events = append(events, ev)
				mu.Unlock()
			}
		}
	})

	// Unloading when no model is loaded must return false and not emit an event.
	if unloaded := trSvc.UnloadTranslationModel(); unloaded {
		t.Fatalf("expected UnloadTranslationModel to return false when nothing is loaded")
	}
	mu.Lock()
	if len(events) != 0 {
		mu.Unlock()
		t.Fatalf("expected 0 model-state events when nothing loaded, got %d", len(events))
	}
	mu.Unlock()
}
