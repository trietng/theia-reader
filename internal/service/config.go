package service

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"theia/internal/migration"
)

const (
	ConfigVersion               = "0.1.1"
	DefaultChapterPrefetchCount = 1
	MaxChapterPrefetchCount     = 5
)

// ReadingAppearance holds typography and visual theme settings for the EPUB reader.
type ReadingAppearance struct {
	Theme       string  `json:"theme"`
	FontFamily  string  `json:"fontFamily"`
	FontSize    int     `json:"fontSize"`
	LineHeight  float64 `json:"lineHeight"`
	IsJustified bool    `json:"isJustified"`
	LayoutFlow  string  `json:"layoutFlow"`
}

// DefaultReadingAppearance returns the default reader appearance settings.
func DefaultReadingAppearance() ReadingAppearance {
	return ReadingAppearance{
		Theme:       "parchment",
		FontFamily:  "Literata",
		FontSize:    18,
		LineHeight:  1.65,
		IsJustified: true,
		LayoutFlow:  "paginated",
	}
}

// NormalizeReadingAppearance validates and clamps ReadingAppearance fields to supported values.
func NormalizeReadingAppearance(a ReadingAppearance) ReadingAppearance {
	def := DefaultReadingAppearance()

	switch a.Theme {
	case "parchment", "crisp", "sepia", "night":
	default:
		a.Theme = def.Theme
	}

	switch a.FontFamily {
	case "Literata", "Hanken Grotesk", "Georgia", "serif":
	default:
		if !IsValidCustomFontID(a.FontFamily) {
			a.FontFamily = def.FontFamily
		}
	}

	if a.FontSize == 0 {
		a.FontSize = def.FontSize
	} else if a.FontSize < 13 {
		a.FontSize = 13
	} else if a.FontSize > 28 {
		a.FontSize = 28
	}

	if a.LineHeight <= 0 {
		a.LineHeight = def.LineHeight
	} else if a.LineHeight < 1.0 {
		a.LineHeight = 1.0
	} else if a.LineHeight > 3.0 {
		a.LineHeight = 3.0
	}

	switch a.LayoutFlow {
	case "paginated", "scrolled":
	default:
		a.LayoutFlow = def.LayoutFlow
	}

	return a
}

// LLMConfig holds shared local llama.cpp (yzma) runtime settings used by Translation and TTS.
type LLMConfig struct {
	Backend            string `json:"backend"`
	IdleTimeoutMinutes int    `json:"idleTimeoutMinutes"` // -1 = never unload, 1..120 = minutes (0 defaults to 5)
}

// DefaultLLMConfig returns the default shared local LLM runtime settings.
func DefaultLLMConfig() LLMConfig {
	defaultBackend := "cpu"
	if runtime.GOOS == "darwin" {
		defaultBackend = "metal"
	}
	return LLMConfig{
		Backend:            defaultBackend,
		IdleTimeoutMinutes: 5,
	}
}

// NormalizeLLMConfig validates and clamps LLMConfig fields.
func NormalizeLLMConfig(c LLMConfig) LLMConfig {
	def := DefaultLLMConfig()

	switch strings.ToLower(strings.TrimSpace(c.Backend)) {
	case "cpu", "vulkan", "cuda", "metal", "rocm":
		c.Backend = strings.ToLower(strings.TrimSpace(c.Backend))
	default:
		c.Backend = def.Backend
	}

	if c.IdleTimeoutMinutes == 0 {
		c.IdleTimeoutMinutes = def.IdleTimeoutMinutes
	} else if c.IdleTimeoutMinutes < 0 {
		c.IdleTimeoutMinutes = -1
	} else if c.IdleTimeoutMinutes > 120 {
		c.IdleTimeoutMinutes = 120
	}

	return c
}

// TranslationConfig holds local chapter translation settings (Hy-MT3 / custom GGUF model).
type TranslationConfig struct {
	CustomModelPath string `json:"customModelPath"`
	TargetLanguage  string `json:"targetLanguage"`
	ContextSize     int    `json:"contextSize"`
}

// DefaultTranslationConfig returns the default translation configuration.
func DefaultTranslationConfig() TranslationConfig {
	return TranslationConfig{
		CustomModelPath: "",
		TargetLanguage:  "English",
		ContextSize:     4096,
	}
}

// NormalizeTranslationConfig validates and clamps TranslationConfig fields.
func NormalizeTranslationConfig(t TranslationConfig) TranslationConfig {
	def := DefaultTranslationConfig()

	t.CustomModelPath = strings.TrimSpace(t.CustomModelPath)
	t.TargetLanguage = strings.TrimSpace(t.TargetLanguage)
	if t.TargetLanguage == "" {
		t.TargetLanguage = def.TargetLanguage
	}

	if t.ContextSize == 0 {
		t.ContextSize = def.ContextSize
	} else if t.ContextSize < 2048 {
		t.ContextSize = 2048
	} else if t.ContextSize > 8192 {
		t.ContextSize = 8192
	}

	return t
}

// TTSConfig holds local Read Aloud (TTS) settings (Kokoro-82M or custom GGUF + mmproj).
type TTSConfig struct {
	CustomModelPath  string  `json:"customModelPath"`
	CustomMMProjPath string  `json:"customMmprojPath"`
	Voice            string  `json:"voice"`
	Speed            float64 `json:"speed"`
	AutoAdvance      bool    `json:"autoAdvance"`
}

// DefaultTTSConfig returns the default local TTS configuration.
func DefaultTTSConfig() TTSConfig {
	return TTSConfig{
		CustomModelPath:  "",
		CustomMMProjPath: "",
		Voice:            "",
		Speed:            1.0,
		AutoAdvance:      true,
	}
}

// NormalizeTTSConfig validates and clamps TTSConfig fields.
func NormalizeTTSConfig(t TTSConfig) TTSConfig {
	def := DefaultTTSConfig()
	t.CustomModelPath = strings.TrimSpace(t.CustomModelPath)
	t.CustomMMProjPath = strings.TrimSpace(t.CustomMMProjPath)
	t.Voice = strings.TrimSpace(t.Voice)

	if t.Speed <= 0 {
		t.Speed = def.Speed
	} else if t.Speed < 0.75 {
		t.Speed = 0.75
	} else if t.Speed > 2.0 {
		t.Speed = 2.0
	}

	return t
}

// NormalizeWebSearchEngine validates a web search engine identifier, defaulting to "google".
func NormalizeWebSearchEngine(engine string) string {
	switch strings.ToLower(strings.TrimSpace(engine)) {
	case "google", "duckduckgo", "bing", "yandex":
		return strings.ToLower(strings.TrimSpace(engine))
	default:
		return "google"
	}
}

// NormalizeLogLevel validates a log level string ("debug", "info", "warn", "error"), defaulting to "info".
func NormalizeLogLevel(level string) string {
	switch strings.ToLower(strings.TrimSpace(level)) {
	case "debug":
		return "debug"
	case "warn", "warning":
		return "warn"
	case "error":
		return "error"
	default:
		return "info"
	}
}

// NormalizeChapterPrefetchCount clamps online chapter pre-fetch lookahead to [0, MaxChapterPrefetchCount].
// 0 explicitly disables background pre-fetching.
func NormalizeChapterPrefetchCount(count int) int {
	if count < 0 {
		return 0
	}
	if count > MaxChapterPrefetchCount {
		return MaxChapterPrefetchCount
	}
	return count
}

// ConfigData represents persisted application configuration stored in config.json.
type ConfigData struct {
	Version               string            `json:"version"`
	DarkMode              bool              `json:"darkMode"`
	LogLevel              string            `json:"logLevel"`
	ReadingAppearance     ReadingAppearance `json:"readingAppearance"`
	BrowserExecutablePath string            `json:"browserExecutablePath"`
	ChapterPrefetchCount  int               `json:"chapterPrefetchCount"`
	WebSearchEngine       string            `json:"webSearchEngine"`
	LLM                   LLMConfig         `json:"llm"`
	Translation           TranslationConfig `json:"translation"`
	TTS                   TTSConfig         `json:"tts"`
}

// DefaultConfigData returns the default application configuration.
func DefaultConfigData() ConfigData {
	return ConfigData{
		Version:              ConfigVersion,
		DarkMode:             false,
		LogLevel:             "info",
		ReadingAppearance:    DefaultReadingAppearance(),
		ChapterPrefetchCount: DefaultChapterPrefetchCount,
		WebSearchEngine:      "google",
		LLM:                  DefaultLLMConfig(),
		Translation:          DefaultTranslationConfig(),
		TTS:                  DefaultTTSConfig(),
	}
}

// ConfigService manages reading and atomic persistence of config.json.
type ConfigService struct {
	mu               sync.Mutex
	configDir        string
	configFile       string
	configData       ConfigData
	migrationReport  migration.Report
	onLogLevelChange func(level string)
}

// ConfigMigrationReport returns the migration report captured when ConfigService initialized.
func ConfigMigrationReport(cs *ConfigService) migration.Report {
	if cs == nil {
		return migration.Report{}
	}
	cs.mu.Lock()
	defer cs.mu.Unlock()
	return cs.migrationReport
}

func normalizeConfigData(configData ConfigData) ConfigData {
	if strings.TrimSpace(configData.Version) == "" {
		configData.Version = ConfigVersion
	}
	configData.ReadingAppearance = NormalizeReadingAppearance(configData.ReadingAppearance)
	configData.BrowserExecutablePath = strings.TrimSpace(configData.BrowserExecutablePath)
	configData.ChapterPrefetchCount = NormalizeChapterPrefetchCount(configData.ChapterPrefetchCount)
	configData.WebSearchEngine = NormalizeWebSearchEngine(configData.WebSearchEngine)
	configData.LogLevel = NormalizeLogLevel(configData.LogLevel)
	configData.LLM = NormalizeLLMConfig(configData.LLM)
	configData.Translation = NormalizeTranslationConfig(configData.Translation)
	configData.TTS = NormalizeTTSConfig(configData.TTS)
	return configData
}

// AttachLogLevelListener registers a callback invoked whenever LogLevel changes in ConfigService.
func AttachLogLevelListener(cs *ConfigService, fn func(level string)) {
	if cs == nil {
		return
	}
	cs.mu.Lock()
	cs.onLogLevelChange = fn
	cs.mu.Unlock()
}

func getConfigDir() (string, error) {
	homeDir, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(homeDir, ".theia-reader"), nil
}

func getConfigFile(configDir string) string {
	return filepath.Join(configDir, "config.json")
}

// NewConfigService initializes a ConfigService backed by ~/.theia-reader/config.json.
func NewConfigService() (*ConfigService, error) {
	configDir, err := getConfigDir()
	if err != nil {
		return nil, err
	}
	return NewConfigServiceWithDir(configDir)
}

// NewConfigServiceWithDir initializes a ConfigService using a custom config directory.
func NewConfigServiceWithDir(configDir string) (*ConfigService, error) {
	if err := os.MkdirAll(configDir, 0755); err != nil {
		return nil, err
	}

	configFile := getConfigFile(configDir)
	createdFresh := false
	raw, err := os.ReadFile(configFile)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		def := DefaultConfigData()
		encoded, marshalErr := json.MarshalIndent(def, "", "  ")
		if marshalErr != nil {
			return nil, marshalErr
		}
		file, openErr := os.OpenFile(configFile, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
		if openErr == nil {
			_, writeErr := file.Write(append(encoded, '\n'))
			closeErr := file.Close()
			if writeErr != nil {
				return nil, writeErr
			}
			if closeErr != nil {
				return nil, closeErr
			}
			raw = encoded
			createdFresh = true
		} else if !errors.Is(openErr, os.ErrExist) {
			return nil, openErr
		} else {
			raw, err = os.ReadFile(configFile)
			if err != nil {
				return nil, err
			}
		}
	}

	var report migration.Report
	if !createdFresh {
		migrator, migInitErr := newConfigMigrator()
		if migInitErr != nil {
			return nil, migInitErr
		}
		migratedRaw, migReport, migErr := migrator.MigrateFile(
			configFile,
			configBackupDir(configDir),
			validateAndCanonicalizeConfigBytes,
		)
		if migErr != nil {
			return nil, migErr
		}
		raw = migratedRaw
		report = migReport
	} else {
		report = migration.Report{
			FromVersion: ConfigVersion,
			ToVersion:   ConfigVersion,
			Applied:     []migration.AppliedStep{},
			Migrated:    false,
		}
	}

	configData := DefaultConfigData()
	if err := json.Unmarshal(raw, &configData); err != nil {
		return nil, err
	}
	configData = normalizeConfigData(configData)

	return &ConfigService{
		configDir:       configDir,
		configFile:      configFile,
		configData:      configData,
		migrationReport: report,
	}, nil
}

// GetConfigData returns a copy of the current configuration.
func (cs *ConfigService) GetConfigData() ConfigData {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	return cs.configData
}

// GetConfigFilePath returns the file path of config.json.
func (cs *ConfigService) GetConfigFilePath() string {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	return cs.configFile
}

// GetLogsDir returns the directory where rotating log files are stored (~/.theia-reader/logs).
func (cs *ConfigService) GetLogsDir() string {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	return filepath.Join(cs.configDir, "logs")
}

func (cs *ConfigService) writeConfigLocked(configData ConfigData) error {
	configData.Version = ConfigVersion
	configData = normalizeConfigData(configData)

	encoded, err := json.MarshalIndent(configData, "", "  ")
	if err != nil {
		return err
	}

	tmpFile, err := os.CreateTemp(cs.configDir, "config-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	defer func() {
		if tmpPath != "" {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmpFile.Write(append(encoded, '\n')); err != nil {
		_ = tmpFile.Close()
		return err
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		return err
	}
	if err := tmpFile.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, cs.configFile); err != nil {
		return err
	}
	tmpPath = ""
	cs.configData = configData
	return nil
}

// SaveConfigData persists the full ConfigData payload atomically to config.json.
func (cs *ConfigService) SaveConfigData(configData ConfigData) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	return cs.writeConfigLocked(configData)
}

// SetDarkMode updates only the DarkMode setting in config.json.
func (cs *ConfigService) SetDarkMode(darkMode bool) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	next := cs.configData
	next.DarkMode = darkMode
	return cs.writeConfigLocked(next)
}

// SetReadingAppearance updates only the ReadingAppearance defaults in config.json.
func (cs *ConfigService) SetReadingAppearance(appearance ReadingAppearance) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	next := cs.configData
	next.ReadingAppearance = NormalizeReadingAppearance(appearance)
	return cs.writeConfigLocked(next)
}

// SetBrowserExecutablePath updates only the BrowserExecutablePath setting in config.json.
func (cs *ConfigService) SetBrowserExecutablePath(path string) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	next := cs.configData
	next.BrowserExecutablePath = strings.TrimSpace(path)
	return cs.writeConfigLocked(next)
}

// SetChapterPrefetchCount updates only the ChapterPrefetchCount setting in config.json.
func (cs *ConfigService) SetChapterPrefetchCount(count int) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	next := cs.configData
	next.ChapterPrefetchCount = NormalizeChapterPrefetchCount(count)
	return cs.writeConfigLocked(next)
}

// SetWebSearchEngine updates only the WebSearchEngine setting in config.json.
func (cs *ConfigService) SetWebSearchEngine(engine string) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	next := cs.configData
	next.WebSearchEngine = NormalizeWebSearchEngine(engine)
	return cs.writeConfigLocked(next)
}

// SetLogLevel updates only the LogLevel setting in config.json and notifies any live listener.
func (cs *ConfigService) SetLogLevel(level string) error {
	normalized := NormalizeLogLevel(level)
	cs.mu.Lock()
	next := cs.configData
	next.LogLevel = normalized
	err := cs.writeConfigLocked(next)
	cb := cs.onLogLevelChange
	cs.mu.Unlock()
	if err != nil {
		return err
	}
	if cb != nil {
		cb(normalized)
	}
	return nil
}

// SetLLMConfig updates only the shared local LLM runtime settings in config.json.
func (cs *ConfigService) SetLLMConfig(cfg LLMConfig) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	next := cs.configData
	next.LLM = NormalizeLLMConfig(cfg)
	return cs.writeConfigLocked(next)
}

// SetTranslationConfig updates only the Translation settings in config.json.
func (cs *ConfigService) SetTranslationConfig(cfg TranslationConfig) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	next := cs.configData
	next.Translation = NormalizeTranslationConfig(cfg)
	return cs.writeConfigLocked(next)
}

// SetTTSConfig updates only the Read Aloud (TTS) settings in config.json.
func (cs *ConfigService) SetTTSConfig(cfg TTSConfig) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	next := cs.configData
	next.TTS = NormalizeTTSConfig(cfg)
	return cs.writeConfigLocked(next)
}
