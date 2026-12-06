package service

import (
	"os"
	"path/filepath"
	"testing"
)

func TestConfigService_ReadingAppearancePersistence(t *testing.T) {
	tmpDir := t.TempDir()

	cs, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to create ConfigService: %v", err)
	}

	// Verify config.json was created on disk with default readingAppearance
	if _, err := os.Stat(filepath.Join(tmpDir, "config.json")); err != nil {
		t.Fatalf("expected config.json to exist: %v", err)
	}

	initial := cs.GetConfigData()
	def := DefaultReadingAppearance()
	if initial.ReadingAppearance != def {
		t.Fatalf("expected default readingAppearance %+v, got %+v", def, initial.ReadingAppearance)
	}

	// Update darkMode and readingAppearance independently
	if err := cs.SetDarkMode(true); err != nil {
		t.Fatalf("failed to set dark mode: %v", err)
	}
	custom := ReadingAppearance{
		Theme:       "night",
		FontFamily:  "Hanken Grotesk",
		FontSize:    22,
		LineHeight:  1.4,
		IsJustified: false,
		LayoutFlow:  "scrolled",
	}
	if err := cs.SetReadingAppearance(custom); err != nil {
		t.Fatalf("failed to set reading appearance: %v", err)
	}

	// Reopen from disk and verify both persisted without clobbering each other
	reopened, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to reopen ConfigService: %v", err)
	}
	got := reopened.GetConfigData()
	if !got.DarkMode {
		t.Errorf("expected DarkMode true after reopen")
	}
	if got.ReadingAppearance != custom {
		t.Errorf("expected readingAppearance %+v, got %+v", custom, got.ReadingAppearance)
	}

	// Verify normalization clamps out-of-range / invalid values
	if err := reopened.SetReadingAppearance(ReadingAppearance{
		Theme:       "invalid",
		FontFamily:  "Comic Sans",
		FontSize:    99,
		LineHeight:  0,
		IsJustified: true,
		LayoutFlow:  "unknown",
	}); err != nil {
		t.Fatalf("failed to set invalid appearance: %v", err)
	}
	norm := reopened.GetConfigData().ReadingAppearance
	if norm.Theme != "parchment" || norm.FontFamily != "Literata" || norm.FontSize != 28 || norm.LineHeight != 1.65 || norm.LayoutFlow != "paginated" {
		t.Errorf("unexpected normalized appearance: %+v", norm)
	}

	// Verify valid custom font IDs ("custom:<id>") are preserved by normalization
	if err := reopened.SetReadingAppearance(ReadingAppearance{
		Theme:       "sepia",
		FontFamily:  "custom:bookerly",
		FontSize:    20,
		LineHeight:  1.65,
		IsJustified: true,
		LayoutFlow:  "paginated",
	}); err != nil {
		t.Fatalf("failed to set custom font appearance: %v", err)
	}
	if gotFont := reopened.GetConfigData().ReadingAppearance.FontFamily; gotFont != "custom:bookerly" {
		t.Errorf("expected custom font id 'custom:bookerly' to be preserved, got %q", gotFont)
	}
}

func TestConfigService_BrowserExecutablePathPersistence(t *testing.T) {
	tmpDir := t.TempDir()
	cs, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to create ConfigService: %v", err)
	}

	if got := cs.GetConfigData().BrowserExecutablePath; got != "" {
		t.Fatalf("expected empty default BrowserExecutablePath, got %q", got)
	}

	if err := cs.SetDarkMode(true); err != nil {
		t.Fatalf("failed to set dark mode: %v", err)
	}
	if err := cs.SetBrowserExecutablePath("  C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe  "); err != nil {
		t.Fatalf("failed to set browserExecutablePath: %v", err)
	}

	reopened, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to reopen ConfigService: %v", err)
	}
	got := reopened.GetConfigData()
	want := `C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe`
	if got.BrowserExecutablePath != want {
		t.Errorf("BrowserExecutablePath = %q, want %q", got.BrowserExecutablePath, want)
	}
	if !got.DarkMode {
		t.Errorf("expected DarkMode to remain true")
	}

	if err := reopened.SetBrowserExecutablePath("   "); err != nil {
		t.Fatalf("failed to clear browserExecutablePath: %v", err)
	}
	if cleared := reopened.GetConfigData().BrowserExecutablePath; cleared != "" {
		t.Errorf("expected cleared BrowserExecutablePath, got %q", cleared)
	}
}

func TestConfigService_TranslationConfigPersistence(t *testing.T) {
	tmpDir := t.TempDir()
	cs, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to create ConfigService: %v", err)
	}

	initial := cs.GetConfigData().Translation
	def := DefaultTranslationConfig()
	if initial != def {
		t.Fatalf("expected default TranslationConfig %+v, got %+v", def, initial)
	}

	custom := TranslationConfig{
		CustomModelPath: "  C:\\models\\custom.gguf  ",
		TargetLanguage:  "Japanese",
		ContextSize:     8192,
	}
	if err := cs.SetTranslationConfig(custom); err != nil {
		t.Fatalf("failed to save TranslationConfig: %v", err)
	}

	reopened, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to reopen ConfigService: %v", err)
	}
	got := reopened.GetConfigData().Translation
	if got.CustomModelPath != `C:\models\custom.gguf` || got.TargetLanguage != "Japanese" || got.ContextSize != 8192 {
		t.Fatalf("unexpected persisted TranslationConfig: %+v", got)
	}

	if err := reopened.SetTranslationConfig(TranslationConfig{
		TargetLanguage: "   ",
		ContextSize:    512,
	}); err != nil {
		t.Fatalf("failed to save invalid TranslationConfig: %v", err)
	}
	norm := reopened.GetConfigData().Translation
	if norm.TargetLanguage != "English" || norm.ContextSize != 2048 {
		t.Fatalf("unexpected normalized TranslationConfig: %+v", norm)
	}
}

func TestConfigService_LLMAndTTSConfigPersistence(t *testing.T) {
	tmpDir := t.TempDir()
	cs, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to create ConfigService: %v", err)
	}

	if err := cs.SetLLMConfig(LLMConfig{
		Backend:            "vulkan",
		IdleTimeoutMinutes: 15,
	}); err != nil {
		t.Fatalf("SetLLMConfig failed: %v", err)
	}
	if err := cs.SetTTSConfig(TTSConfig{
		CustomModelPath:  "  C:\\models\\tts.gguf  ",
		CustomMMProjPath: "  C:\\models\\mmproj.gguf  ",
		Voice:            "  alba  ",
		Speed:            1.25,
		AutoAdvance:      false,
	}); err != nil {
		t.Fatalf("SetTTSConfig failed: %v", err)
	}

	reopened, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to reopen ConfigService: %v", err)
	}
	gotLLM := reopened.GetConfigData().LLM
	if gotLLM.Backend != "vulkan" || gotLLM.IdleTimeoutMinutes != 15 {
		t.Fatalf("unexpected persisted LLMConfig: %+v", gotLLM)
	}
	gotTTS := reopened.GetConfigData().TTS
	if gotTTS.CustomModelPath != `C:\models\tts.gguf` || gotTTS.CustomMMProjPath != `C:\models\mmproj.gguf` || gotTTS.Voice != "alba" || gotTTS.Speed != 1.25 || gotTTS.AutoAdvance {
		t.Fatalf("unexpected persisted TTSConfig: %+v", gotTTS)
	}

	// Normalization checks
	_ = reopened.SetLLMConfig(LLMConfig{Backend: "bogus", IdleTimeoutMinutes: -5})
	normLLM := reopened.GetConfigData().LLM
	if normLLM.Backend != DefaultLLMConfig().Backend || normLLM.IdleTimeoutMinutes != -1 {
		t.Fatalf("unexpected normalized LLMConfig: %+v", normLLM)
	}
	_ = reopened.SetTTSConfig(TTSConfig{Speed: 5.0, AutoAdvance: true})
	normTTS := reopened.GetConfigData().TTS
	if normTTS.Speed != 2.0 || !normTTS.AutoAdvance {
		t.Fatalf("unexpected normalized TTSConfig: %+v", normTTS)
	}
}

func TestConfigService_WebSearchEnginePersistence(t *testing.T) {
	tmpDir := t.TempDir()
	cs, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to create ConfigService: %v", err)
	}

	if got := cs.GetConfigData().WebSearchEngine; got != "google" {
		t.Fatalf("expected default WebSearchEngine \"google\", got %q", got)
	}

	for _, tc := range []struct {
		input string
		want  string
	}{
		{"DuckDuckGo", "duckduckgo"},
		{"  BING  ", "bing"},
		{"yandex", "yandex"},
		{"unknown-engine", "google"},
		{"", "google"},
	} {
		if err := cs.SetWebSearchEngine(tc.input); err != nil {
			t.Fatalf("SetWebSearchEngine(%q) failed: %v", tc.input, err)
		}
		if got := cs.GetConfigData().WebSearchEngine; got != tc.want {
			t.Errorf("SetWebSearchEngine(%q) => %q, want %q", tc.input, got, tc.want)
		}
	}

	if err := cs.SetWebSearchEngine("duckduckgo"); err != nil {
		t.Fatalf("failed to save duckduckgo: %v", err)
	}
	reopened, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to reopen ConfigService: %v", err)
	}
	if got := reopened.GetConfigData().WebSearchEngine; got != "duckduckgo" {
		t.Fatalf("expected persisted WebSearchEngine \"duckduckgo\", got %q", got)
	}
}

func TestConfigService_LogLevelPersistenceAndListener(t *testing.T) {
	tmpDir := t.TempDir()
	cs, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to create ConfigService: %v", err)
	}

	if got := cs.GetConfigData().LogLevel; got != "info" {
		t.Fatalf("expected default LogLevel \"info\", got %q", got)
	}
	wantLogsDir := filepath.Join(tmpDir, "logs")
	if got := cs.GetLogsDir(); got != wantLogsDir {
		t.Fatalf("GetLogsDir() = %q, want %q", got, wantLogsDir)
	}

	var notified []string
	AttachLogLevelListener(cs, func(lvl string) {
		notified = append(notified, lvl)
	})

	for _, tc := range []struct {
		input string
		want  string
	}{
		{"DEBUG", "debug"},
		{"warning", "warn"},
		{"error", "error"},
		{"nonsense", "info"},
	} {
		if err := cs.SetLogLevel(tc.input); err != nil {
			t.Fatalf("SetLogLevel(%q) failed: %v", tc.input, err)
		}
		if got := cs.GetConfigData().LogLevel; got != tc.want {
			t.Errorf("SetLogLevel(%q) => %q, want %q", tc.input, got, tc.want)
		}
	}

	if len(notified) != 4 || notified[0] != "debug" || notified[3] != "info" {
		t.Fatalf("unexpected listener notifications: %v", notified)
	}

	if err := cs.SetLogLevel("debug"); err != nil {
		t.Fatalf("failed to save debug level: %v", err)
	}
	reopened, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to reopen ConfigService: %v", err)
	}
	if got := reopened.GetConfigData().LogLevel; got != "debug" {
		t.Fatalf("expected persisted LogLevel \"debug\", got %q", got)
	}
}

func TestConfigService_ChapterPrefetchCountPersistence(t *testing.T) {
	tmpDir := t.TempDir()
	cs, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to create ConfigService: %v", err)
	}

	if got := cs.GetConfigData().ChapterPrefetchCount; got != DefaultChapterPrefetchCount {
		t.Fatalf("expected default ChapterPrefetchCount %d, got %d", DefaultChapterPrefetchCount, got)
	}

	// Explicitly disable (0) and verify 0 survives reopen (not reset to default 1).
	if err := cs.SetChapterPrefetchCount(0); err != nil {
		t.Fatalf("SetChapterPrefetchCount(0) failed: %v", err)
	}
	reopened, err := NewConfigServiceWithDir(tmpDir)
	if err != nil {
		t.Fatalf("failed to reopen ConfigService: %v", err)
	}
	if got := reopened.GetConfigData().ChapterPrefetchCount; got != 0 {
		t.Fatalf("expected persisted ChapterPrefetchCount 0, got %d", got)
	}

	// Clamping checks.
	if err := reopened.SetChapterPrefetchCount(-5); err != nil {
		t.Fatalf("SetChapterPrefetchCount(-5) failed: %v", err)
	}
	if got := reopened.GetConfigData().ChapterPrefetchCount; got != 0 {
		t.Fatalf("expected clamped negative ChapterPrefetchCount 0, got %d", got)
	}
	if err := reopened.SetChapterPrefetchCount(99); err != nil {
		t.Fatalf("SetChapterPrefetchCount(99) failed: %v", err)
	}
	if got := reopened.GetConfigData().ChapterPrefetchCount; got != MaxChapterPrefetchCount {
		t.Fatalf("expected clamped high ChapterPrefetchCount %d, got %d", MaxChapterPrefetchCount, got)
	}

	// Legacy config.json without chapterPrefetchCount inherits default 1.
	legacyDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(legacyDir, "config.json"), []byte(`{"version":"0.1.0","darkMode":true}`), 0644); err != nil {
		t.Fatalf("failed to write legacy config: %v", err)
	}
	legacyCS, err := NewConfigServiceWithDir(legacyDir)
	if err != nil {
		t.Fatalf("failed to load legacy config: %v", err)
	}
	if got := legacyCS.GetConfigData().ChapterPrefetchCount; got != DefaultChapterPrefetchCount {
		t.Fatalf("expected legacy config ChapterPrefetchCount %d, got %d", DefaultChapterPrefetchCount, got)
	}
}
