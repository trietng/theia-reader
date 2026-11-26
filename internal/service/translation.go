package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/hybridgroup/yzma/pkg/download"
	"github.com/hybridgroup/yzma/pkg/llama"
)

const (
	translationsDirName        = "translations"
	EventTranslationModelState = "translation:model-state"
)

// TranslationModelStateEvent is emitted over Wails events when the local llama.cpp model loads or unloads.
type TranslationModelStateEvent struct {
	Loaded bool `json:"loaded"`
}

// SupportedTranslationLanguage describes a target language supported by Hy-MT3.
type SupportedTranslationLanguage struct {
	Code        string `json:"code"`
	Name        string `json:"name"`
	ChineseName string `json:"chineseName"`
}

// TranslationRuntimeCheckResult reports whether the llama.cpp shared library is installed.
type TranslationRuntimeCheckResult struct {
	Installed         bool     `json:"installed"`
	Version           string   `json:"version"`
	Backend           string   `json:"backend"`
	LibDir            string   `json:"libDir"`
	AvailableBackends []string `json:"availableBackends"`
	Error             string   `json:"error"`
}

// TranslationModelCheckResult reports whether a valid GGUF model (custom or managed Q4_K_M) is available.
type TranslationModelCheckResult struct {
	Ready            bool   `json:"ready"`
	Source           string `json:"source"` // "custom" | "managed" | "none"
	ModelPath        string `json:"modelPath"`
	ModelName        string `json:"modelName"`
	SizeBytes        int64  `json:"sizeBytes"`
	CustomModelPath  string `json:"customModelPath"`
	CustomModelValid bool   `json:"customModelValid"`
	CustomModelError string `json:"customModelError"`
	ManagedInstalled bool   `json:"managedInstalled"`
	ManagedModelName string `json:"managedModelName"`
	ManagedSizeBytes int64  `json:"managedSizeBytes"`
	ModelsDir        string `json:"modelsDir"`
	Error            string `json:"error"`
}

// TranslationStatusResult is the combined readiness gate result checked by Settings and Readers.
type TranslationStatusResult struct {
	Ready       bool                          `json:"ready"`
	Runtime     TranslationRuntimeCheckResult `json:"runtime"`
	Model       TranslationModelCheckResult   `json:"model"`
	Config      TranslationConfig             `json:"config"`
	ModelLoaded bool                          `json:"modelLoaded"`
}

// CustomModelValidationResult reports the result of checking a user-supplied .gguf file path.
type CustomModelValidationResult struct {
	Valid     bool   `json:"valid"`
	SizeBytes int64  `json:"sizeBytes"`
	Error     string `json:"error"`
}

// TranslationChapterProgress is emitted over Wails events as each paragraph/block finishes translating.
type TranslationChapterProgress struct {
	JobKey         string `json:"jobKey"`
	BookID         string `json:"bookId"`
	SectionKey     string `json:"sectionKey"`
	TargetLang     string `json:"targetLang"`
	Index          int    `json:"index"`
	Completed      int    `json:"completed"`
	Total          int    `json:"total"`
	TranslatedText string `json:"translatedText"`
	Done           bool   `json:"done"`
	Cancelled      bool   `json:"cancelled"`
	Error          string `json:"error"`
}

// ChapterTranslationResult represents a completed or cached chapter/section translation.
type ChapterTranslationResult struct {
	BookID         string             `json:"bookId"`
	SectionKey     string             `json:"sectionKey"`
	TargetLang     string             `json:"targetLang"`
	ModelName      string             `json:"modelName"`
	SourceHash     string             `json:"sourceHash"`
	Blocks         []TranslationBlock `json:"blocks"`
	TranslatedHTML string             `json:"translatedHtml"`
	BilingualHTML  string             `json:"bilingualHtml"`
	Cached         bool               `json:"cached"`
	Cancelled      bool               `json:"cancelled"`
	CreatedAt      int64              `json:"createdAt"`
	ErrorCode      string             `json:"errorCode"`
	Error          string             `json:"error"`
}

type storedChapterTranslation struct {
	Version    int                `json:"version"`
	BookID     string             `json:"bookId"`
	SectionKey string             `json:"sectionKey"`
	TargetLang string             `json:"targetLang"`
	ModelName  string             `json:"modelName"`
	SourceHash string             `json:"sourceHash"`
	Blocks     []TranslationBlock `json:"blocks"`
	CreatedAt  int64              `json:"createdAt"`
}

// TranslationService manages llama.cpp runtime installation, Hy-MT3 / custom GGUF model loading,
// and offline chapter/section translation with disk caching.
type TranslationService struct {
	configService *ConfigService
	bookshelf     *BookshelfService
	onlineSources *OnlineSourcesService
	httpClient    *http.Client

	translationDir string
	libDir         string
	modelsDir      string

	emitMu    sync.RWMutex
	emitEvent func(name string, data any)

	dlMu     sync.Mutex
	dlActive bool
	dlCancel context.CancelFunc

	jobMu      sync.Mutex
	jobCancels map[string]context.CancelFunc

	// Inference serialization & loaded yzma state
	inferMu         sync.Mutex
	engineMu        sync.Mutex
	llamaLibLoaded  bool
	loadedLibDir    string
	loadedModelPath string
	loadedBackend   string
	loadedCtxSize   int
	loadedArch      string
	model           llama.Model
	llamaCtx        llama.Context
	vocab           llama.Vocab
	sampler         llama.Sampler
	idleTimer       *time.Timer

	// Testable hooks (injected in unit tests so tests are 100% offline with zero downloads)
	installRuntimeFn func(ctx context.Context, libDir string, backend string) error
	downloadModelFn  func(ctx context.Context, destPath string) error
	translateBlockFn func(ctx context.Context, text string, targetLang string) (string, error)
	detectBackendsFn func() []string
}

func getTranslationDir() (string, error) {
	configDir, err := getConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(configDir, TranslationDirName), nil
}

// NewTranslationServiceWithDeps initializes TranslationService backed by ~/.theia-reader/translation.
func NewTranslationServiceWithDeps(
	configService *ConfigService,
	bookshelf *BookshelfService,
	onlineSources *OnlineSourcesService,
) (*TranslationService, error) {
	dir, err := getTranslationDir()
	if err != nil {
		return nil, err
	}
	return NewTranslationServiceWithDir(dir, configService, bookshelf, onlineSources)
}

// NewTranslationServiceWithDir initializes TranslationService using a custom base directory (also used by tests).
func NewTranslationServiceWithDir(
	translationDir string,
	configService *ConfigService,
	bookshelf *BookshelfService,
	onlineSources *OnlineSourcesService,
) (*TranslationService, error) {
	if err := os.MkdirAll(translationDir, 0755); err != nil {
		return nil, fmt.Errorf("failed to create translation directory: %w", err)
	}
	svc := &TranslationService{
		configService:  configService,
		bookshelf:      bookshelf,
		onlineSources:  onlineSources,
		httpClient:     &http.Client{Timeout: 0},
		translationDir: translationDir,
		libDir:         filepath.Join(translationDir, "lib"),
		modelsDir:      filepath.Join(translationDir, "models"),
		jobCancels:     make(map[string]context.CancelFunc),
	}
	return svc, nil
}

// AttachTranslationEventEmitter connects a Wails event emitter without exposing a func-typed method on the service.
func AttachTranslationEventEmitter(svc *TranslationService, fn func(name string, data any)) {
	if svc == nil {
		return
	}
	svc.emitMu.Lock()
	svc.emitEvent = fn
	svc.emitMu.Unlock()
}

func (s *TranslationService) emit(name string, data any) {
	s.emitMu.RLock()
	fn := s.emitEvent
	s.emitMu.RUnlock()
	if fn != nil {
		fn(name, data)
	}
}

func (s *TranslationService) currentConfig() TranslationConfig {
	if s.configService != nil {
		return NormalizeTranslationConfig(s.configService.GetConfigData().Translation)
	}
	return DefaultTranslationConfig()
}

// GetTranslationDir returns the root directory holding translation runtime libraries and managed models.
func (s *TranslationService) GetTranslationDir() string {
	return s.translationDir
}

// GetSupportedTranslationLanguages returns the curated list of languages supported by Hy-MT3.
func (s *TranslationService) GetSupportedTranslationLanguages() []SupportedTranslationLanguage {
	return []SupportedTranslationLanguage{
		{Code: "en", Name: "English", ChineseName: "英语"},
		{Code: "zh", Name: "Chinese", ChineseName: "中文"},
		{Code: "zh-TR", Name: "Traditional Chinese", ChineseName: "繁体中文"},
		{Code: "ja", Name: "Japanese", ChineseName: "日语"},
		{Code: "ko", Name: "Korean", ChineseName: "韩语"},
		{Code: "es", Name: "Spanish", ChineseName: "西班牙语"},
		{Code: "fr", Name: "French", ChineseName: "法语"},
		{Code: "de", Name: "German", ChineseName: "德语"},
		{Code: "pt", Name: "Portuguese", ChineseName: "葡萄牙语"},
		{Code: "ru", Name: "Russian", ChineseName: "俄语"},
		{Code: "it", Name: "Italian", ChineseName: "意大利语"},
		{Code: "vi", Name: "Vietnamese", ChineseName: "越南语"},
		{Code: "th", Name: "Thai", ChineseName: "泰语"},
		{Code: "id", Name: "Indonesian", ChineseName: "印尼语"},
		{Code: "ms", Name: "Malay", ChineseName: "马来语"},
		{Code: "ar", Name: "Arabic", ChineseName: "阿拉伯语"},
		{Code: "hi", Name: "Hindi", ChineseName: "印地语"},
		{Code: "tr", Name: "Turkish", ChineseName: "土耳其语"},
		{Code: "pl", Name: "Polish", ChineseName: "波兰语"},
		{Code: "nl", Name: "Dutch", ChineseName: "荷兰语"},
		{Code: "uk", Name: "Ukrainian", ChineseName: "乌克兰语"},
		{Code: "cs", Name: "Czech", ChineseName: "捷克语"},
		{Code: "tl", Name: "Filipino", ChineseName: "菲律宾语"},
		{Code: "yue", Name: "Cantonese", ChineseName: "粤语"},
		{Code: "sv", Name: "Swedish", ChineseName: "瑞典语"},
		{Code: "da", Name: "Danish", ChineseName: "丹麦语"},
		{Code: "fi", Name: "Finnish", ChineseName: "芬兰语"},
		{Code: "nb", Name: "Norwegian", ChineseName: "挪威语"},
		{Code: "el", Name: "Greek", ChineseName: "希腊语"},
		{Code: "ro", Name: "Romanian", ChineseName: "罗马尼亚语"},
		{Code: "hu", Name: "Hungarian", ChineseName: "匈牙利语"},
		{Code: "he", Name: "Hebrew", ChineseName: "希伯来语"},
		{Code: "fa", Name: "Persian", ChineseName: "波斯语"},
		{Code: "bn", Name: "Bengali", ChineseName: "孟加拉语"},
		{Code: "ta", Name: "Tamil", ChineseName: "泰米尔语"},
		{Code: "ur", Name: "Urdu", ChineseName: "乌尔都语"},
	}
}

func (s *TranslationService) availableBackends() []string {
	if s.detectBackendsFn != nil {
		return s.detectBackendsFn()
	}
	return detectHostBackends()
}

// CheckTranslationRuntime checks whether llama.cpp shared libraries are installed in ~/.theia-reader/translation/lib.
func (s *TranslationService) CheckTranslationRuntime() TranslationRuntimeCheckResult {
	cfg := s.currentConfig()
	res := TranslationRuntimeCheckResult{
		Installed:         false,
		Backend:           cfg.Backend,
		LibDir:            s.libDir,
		AvailableBackends: s.availableBackends(),
	}

	if download.AlreadyInstalled(s.libDir) {
		res.Installed = true
		if rec, err := download.ReadInstallRecord(s.libDir); err == nil && rec != nil {
			res.Version = rec.Tag
			if rec.Processor != "" {
				res.Backend = rec.Processor
			}
		}
		if res.Version == "" {
			if tag, _, err := download.ParsePinnedVersion(PinnedLlamaVersion); err == nil {
				res.Version = tag
			}
		}
	}

	return res
}

// ValidateCustomModelPath validates that a user-supplied file exists and has a valid GGUF magic header.
func (s *TranslationService) ValidateCustomModelPath(path string) CustomModelValidationResult {
	size, err := ValidateGGUFFile(path)
	if err != nil {
		return CustomModelValidationResult{
			Valid: false,
			Error: err.Error(),
		}
	}
	return CustomModelValidationResult{
		Valid:     true,
		SizeBytes: size,
	}
}

// CheckTranslationModel checks whether a valid GGUF model (custom override or managed Q4_K_M) is ready.
func (s *TranslationService) CheckTranslationModel() TranslationModelCheckResult {
	cfg := s.currentConfig()
	managedPath := filepath.Join(s.modelsDir, DefaultManagedModelName)

	res := TranslationModelCheckResult{
		Ready:            false,
		Source:           "none",
		CustomModelPath:  cfg.CustomModelPath,
		ManagedModelName: DefaultManagedModelName,
		ManagedSizeBytes: DefaultManagedModelBytes,
		ModelsDir:        s.modelsDir,
	}

	if managedSize, err := ValidateGGUFFile(managedPath); err == nil {
		res.ManagedInstalled = true
		res.ManagedSizeBytes = managedSize
	}

	if cfg.CustomModelPath != "" {
		if customSize, err := ValidateGGUFFile(cfg.CustomModelPath); err == nil {
			res.Ready = true
			res.Source = "custom"
			res.ModelPath = cfg.CustomModelPath
			res.ModelName = filepath.Base(cfg.CustomModelPath)
			res.SizeBytes = customSize
			res.CustomModelValid = true
			return res
		} else {
			res.CustomModelValid = false
			res.CustomModelError = err.Error()
			res.Error = "Custom model path is invalid: " + err.Error()
			return res
		}
	}

	if res.ManagedInstalled {
		res.Ready = true
		res.Source = "managed"
		res.ModelPath = managedPath
		res.ModelName = DefaultManagedModelName
		res.SizeBytes = res.ManagedSizeBytes
	}

	return res
}

// GetTranslationStatus returns the combined readiness state of the translation runtime and model.
func (s *TranslationService) GetTranslationStatus() TranslationStatusResult {
	rt := s.CheckTranslationRuntime()
	mdl := s.CheckTranslationModel()
	cfg := s.currentConfig()

	s.engineMu.Lock()
	loaded := s.model != 0 && s.llamaCtx != 0
	s.engineMu.Unlock()

	return TranslationStatusResult{
		Ready:       rt.Installed && mdl.Ready,
		Runtime:     rt,
		Model:       mdl,
		Config:      cfg,
		ModelLoaded: loaded,
	}
}

// InstallTranslationRuntime downloads the pinned llama.cpp shared library via yzma/pkg/download.
func (s *TranslationService) InstallTranslationRuntime(backend string) (TranslationRuntimeCheckResult, error) {
	normBackend := NormalizeTranslationConfig(TranslationConfig{Backend: backend}).Backend

	s.dlMu.Lock()
	if s.dlActive {
		s.dlMu.Unlock()
		return s.CheckTranslationRuntime(), errors.New("another translation download is already in progress")
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.dlActive = true
	s.dlCancel = cancel
	s.dlMu.Unlock()

	defer func() {
		cancel()
		s.dlMu.Lock()
		s.dlActive = false
		s.dlCancel = nil
		s.dlMu.Unlock()
	}()

	// Unload any active model before modifying shared libraries.
	s.UnloadTranslationModel()

	trLog := slog.Default().With("component", "translation")
	trLog.Info("installing llama.cpp runtime", "backend", normBackend, "libDir", s.libDir)

	// Persist selected backend in config.
	if s.configService != nil {
		cfg := s.currentConfig()
		cfg.Backend = normBackend
		_ = s.configService.SetTranslationConfig(cfg)
	}

	var err error
	if s.installRuntimeFn != nil {
		err = s.installRuntimeFn(ctx, s.libDir, normBackend)
	} else {
		err = defaultInstallTranslationRuntime(ctx, s.libDir, normBackend, func(p TranslationDownloadProgress) {
			s.emit(EventTranslationDownloadProgress, p)
		})
	}

	if err != nil {
		trLog.Error("failed to install llama.cpp runtime", "backend", normBackend, "err", err)
		s.emit(EventTranslationDownloadProgress, TranslationDownloadProgress{
			Kind:   "runtime",
			Active: false,
			Error:  err.Error(),
		})
		res := s.CheckTranslationRuntime()
		res.Error = err.Error()
		return res, err
	}

	trLog.Info("llama.cpp runtime installed", "backend", normBackend)
	s.emit(EventTranslationDownloadProgress, TranslationDownloadProgress{
		Kind:    "runtime",
		Active:  false,
		Percent: 100,
		Message: "Runtime installed",
	})
	return s.CheckTranslationRuntime(), nil
}

// DownloadTranslationModel downloads the managed Hy-MT3-1.8B-Q4_K_M.gguf model with SHA-256 verification.
func (s *TranslationService) DownloadTranslationModel() (TranslationModelCheckResult, error) {
	s.dlMu.Lock()
	if s.dlActive {
		s.dlMu.Unlock()
		return s.CheckTranslationModel(), errors.New("another translation download is already in progress")
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.dlActive = true
	s.dlCancel = cancel
	s.dlMu.Unlock()

	defer func() {
		cancel()
		s.dlMu.Lock()
		s.dlActive = false
		s.dlCancel = nil
		s.dlMu.Unlock()
	}()

	destPath := filepath.Join(s.modelsDir, DefaultManagedModelName)
	trLog := slog.Default().With("component", "translation")
	trLog.Info("downloading managed translation model", "model", DefaultManagedModelName, "dest", destPath)

	var err error
	if s.downloadModelFn != nil {
		err = s.downloadModelFn(ctx, destPath)
	} else {
		err = defaultDownloadManagedModel(
			ctx,
			s.httpClient,
			DefaultManagedModelURL,
			destPath,
			DefaultManagedModelSHA256,
			func(p TranslationDownloadProgress) {
				s.emit(EventTranslationDownloadProgress, p)
			},
		)
	}

	if err != nil {
		trLog.Error("managed translation model download failed", "model", DefaultManagedModelName, "err", err)
		s.emit(EventTranslationDownloadProgress, TranslationDownloadProgress{
			Kind:   "model",
			Active: false,
			Error:  err.Error(),
		})
		res := s.CheckTranslationModel()
		res.Error = err.Error()
		return res, err
	}

	trLog.Info("managed translation model downloaded", "model", DefaultManagedModelName)
	s.emit(EventTranslationDownloadProgress, TranslationDownloadProgress{
		Kind:       "model",
		Active:     false,
		Downloaded: DefaultManagedModelBytes,
		Total:      DefaultManagedModelBytes,
		Percent:    100,
		Message:    "Model ready",
	})
	return s.CheckTranslationModel(), nil
}

// CancelTranslationDownload aborts any active runtime or model download.
func (s *TranslationService) CancelTranslationDownload() bool {
	s.dlMu.Lock()
	cancel := s.dlCancel
	s.dlMu.Unlock()
	if cancel != nil {
		cancel()
		return true
	}
	return false
}

// DeleteManagedTranslationModel deletes the managed Hy-MT3-1.8B-Q4_K_M.gguf file to free disk space.
func (s *TranslationService) DeleteManagedTranslationModel() (TranslationModelCheckResult, error) {
	managedPath := filepath.Join(s.modelsDir, DefaultManagedModelName)

	s.engineMu.Lock()
	isLoaded := s.loadedModelPath == managedPath && s.model != 0
	s.engineMu.Unlock()	
	if isLoaded {
		s.UnloadTranslationModel()
	}

	if err := os.Remove(managedPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return s.CheckTranslationModel(), fmt.Errorf("failed to delete managed model: %w", err)
	}
	_ = os.Remove(managedPath + ".part")
	return s.CheckTranslationModel(), nil
}

// UnloadTranslationModel frees the currently loaded llama.cpp model and context from memory.
func (s *TranslationService) UnloadTranslationModel() bool {
	s.inferMu.Lock()
	defer s.inferMu.Unlock()
	return s.unloadEngineLocked()
}

func (s *TranslationService) unloadEngineLocked() bool {
	s.engineMu.Lock()

	if s.idleTimer != nil {
		s.idleTimer.Stop()
		s.idleTimer = nil
	}

	hadModel := s.model != 0 || s.llamaCtx != 0
	if s.sampler != 0 {
		llama.SamplerFree(s.sampler)
		s.sampler = 0
	}
	if s.llamaCtx != 0 {
		_ = llama.Free(s.llamaCtx)
		s.llamaCtx = 0
	}
	if s.model != 0 {
		_ = llama.ModelFree(s.model)
		s.model = 0
	}
	s.vocab = 0
	s.loadedModelPath = ""
	s.loadedArch = ""
	s.engineMu.Unlock()

	if hadModel {
		slog.Default().With("component", "translation").Info("unloaded translation model from memory")
		s.emit(EventTranslationModelState, TranslationModelStateEvent{Loaded: false})
	}
	return hadModel
}

// Close releases all llama.cpp resources cleanly on application shutdown.
func (s *TranslationService) Close() {
	s.CancelTranslationDownload()

	s.jobMu.Lock()
	for k, cancel := range s.jobCancels {
		cancel()
		delete(s.jobCancels, k)
	}
	s.jobMu.Unlock()

	s.inferMu.Lock()
	defer s.inferMu.Unlock()
	s.unloadEngineLocked()

	s.engineMu.Lock()
	if s.llamaLibLoaded {
		llama.Close()
		s.llamaLibLoaded = false
		s.loadedLibDir = ""
	}
	s.engineMu.Unlock()
}

func (s *TranslationService) resetIdleTimerLocked() {
	mins := s.currentConfig().IdleTimeoutMinutes
	s.engineMu.Lock()
	defer s.engineMu.Unlock()
	if s.idleTimer != nil {
		s.idleTimer.Stop()
		s.idleTimer = nil
	}
	if mins <= 0 || (s.model == 0 && s.llamaCtx == 0) {
		return
	}
	s.idleTimer = time.AfterFunc(time.Duration(mins)*time.Minute, func() {
		s.UnloadTranslationModel()
	})
}

// RefreshTranslationIdleTimer applies the latest IdleTimeoutMinutes setting to an already-loaded model.
func (s *TranslationService) RefreshTranslationIdleTimer() {
	s.resetIdleTimerLocked()
}

func (s *TranslationService) ensureEngineLoadedLocked(status TranslationStatusResult) error {
	targetModelPath := status.Model.ModelPath
	targetBackend := status.Runtime.Backend
	targetCtxSize := status.Config.ContextSize
	if targetCtxSize < 2048 {
		targetCtxSize = 4096
	}

	s.engineMu.Lock()
	alreadyMatches := s.llamaLibLoaded &&
		s.model != 0 &&
		s.llamaCtx != 0 &&
		s.loadedLibDir == s.libDir &&
		s.loadedModelPath == targetModelPath &&
		s.loadedBackend == targetBackend &&
		s.loadedCtxSize == targetCtxSize
	s.engineMu.Unlock()

	if alreadyMatches {
		return nil
	}

	// Free existing model/context before reloading.
	s.unloadEngineLocked()

	s.engineMu.Lock()
	needLoadLib := !s.llamaLibLoaded || s.loadedLibDir != s.libDir
	s.engineMu.Unlock()

	if needLoadLib {
		if err := llama.Load(s.libDir); err != nil {
			return fmt.Errorf("failed to load llama.cpp shared library from %s: %w", s.libDir, err)
		}
		llama.LogSet(llama.LogSilent())
		if err := llama.Init(); err != nil {
			return fmt.Errorf("failed to initialize llama.cpp backend: %w", err)
		}
		s.engineMu.Lock()
		s.llamaLibLoaded = true
		s.loadedLibDir = s.libDir
		s.engineMu.Unlock()
	}

	mParams := llama.ModelDefaultParams()
	if targetBackend == "cpu" {
		mParams.SetCPUOnly()
	} else {
		mParams.NGpuLayers = 99
	}

	model, err := llama.ModelLoadFromFile(targetModelPath, mParams)
	if err != nil || model == 0 {
		if err == nil {
			err = errors.New("llama.ModelLoadFromFile returned null model")
		}
		return fmt.Errorf("failed to load GGUF model %s: %w", filepath.Base(targetModelPath), err)
	}

	cParams := llama.ContextDefaultParams()
	cParams.NCtx = uint32(targetCtxSize)
	cParams.NBatch = 1024
	if targetBackend == "cpu" {
		cParams.Offload_kqv = 0
		cParams.OpOffload = 0
	}

	lctx, err := llama.InitFromModel(model, cParams)
	if err != nil || lctx == 0 {
		_ = llama.ModelFree(model)
		if err == nil {
			err = errors.New("llama.InitFromModel returned null context")
		}
		return fmt.Errorf("failed to initialize llama.cpp context: %w", err)
	}

	vocab := llama.ModelGetVocab(model)
	arch, _ := llama.ModelMetaValStr(model, "general.architecture")

	sampler := llama.SamplerChainInit(llama.SamplerChainDefaultParams())
	nVocab := llama.VocabNTokens(vocab)
	llama.SamplerChainAdd(sampler, llama.SamplerInitPenalties(nVocab, 64, 1.05, 0.0, 0.0))
	llama.SamplerChainAdd(sampler, llama.SamplerInitTopK(20))
	llama.SamplerChainAdd(sampler, llama.SamplerInitTopP(0.6, 1))
	llama.SamplerChainAdd(sampler, llama.SamplerInitTemp(0.7))
	llama.SamplerChainAdd(sampler, llama.SamplerInitDist(llama.DefaultSeed))

	s.engineMu.Lock()
	s.model = model
	s.llamaCtx = lctx
	s.vocab = vocab
	s.sampler = sampler
	s.loadedModelPath = targetModelPath
	s.loadedBackend = targetBackend
	s.loadedCtxSize = targetCtxSize
	s.loadedArch = strings.ToLower(strings.TrimSpace(arch))
	s.engineMu.Unlock()

	slog.Default().With("component", "translation").Info("loaded translation model",
		"model", filepath.Base(targetModelPath),
		"backend", targetBackend,
		"ctxSize", targetCtxSize,
		"arch", s.loadedArch,
	)
	s.emit(EventTranslationModelState, TranslationModelStateEvent{Loaded: true})
	return nil
}

func (s *TranslationService) formatPromptForLoadedModel(userPrompt string) (string, bool) {
	s.engineMu.Lock()
	arch := s.loadedArch
	model := s.model
	s.engineMu.Unlock()

	// Verified Hy-MT3 / hunyuan-dense chat template (no system prompt, exact special tokens).
	if arch == "" || strings.Contains(arch, "hunyuan") {
		return WrapHyMT3ChatPrompt(userPrompt), false
	}

	// Fallback for user-supplied non-Hunyuan GGUF models: apply embedded chat template if available.
	if tmpl := llama.ModelChatTemplate(model, ""); tmpl != "" {
		msgs := []llama.ChatMessage{llama.NewChatMessage("user", userPrompt)}
		bufSize := len(userPrompt)*2 + 512
		if bufSize < 2048 {
			bufSize = 2048
		}
		buf := make([]byte, bufSize)
		n := llama.ChatApplyTemplate(tmpl, msgs, true, buf)
		if n > 0 && int(n) > len(buf) {
			buf = make([]byte, n+16)
			n = llama.ChatApplyTemplate(tmpl, msgs, true, buf)
		}
		if n > 0 && int(n) <= len(buf) {
			return string(buf[:n]), true
		}
	}

	return userPrompt + "\n", true
}

func (s *TranslationService) translateSingleBlock(
	ctx context.Context,
	status TranslationStatusResult,
	text string,
	targetLang string,
) (string, error) {
	if s.translateBlockFn != nil {
		return s.translateBlockFn(ctx, text, targetLang)
	}

	s.inferMu.Lock()
	defer s.inferMu.Unlock()

	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := s.ensureEngineLoadedLocked(status); err != nil {
		return "", err
	}
	defer s.resetIdleTimerLocked()

	mem, err := llama.GetMemory(s.llamaCtx)
	if err == nil {
		_ = llama.MemoryClear(mem, true)
	}
	llama.SamplerReset(s.sampler)

	userPrompt := FormatHyMT3Prompt(text, targetLang)
	formatted, addBOS := s.formatPromptForLoadedModel(userPrompt)
	tokens := llama.Tokenize(s.vocab, formatted, addBOS, true)
	if len(tokens) == 0 {
		return text, nil
	}

	ctxLimit := status.Config.ContextSize
	if ctxLimit < 2048 {
		ctxLimit = 4096
	}
	maxNew := len(tokens)*2 + 128
	if maxNew < 256 {
		maxNew = 256
	}
	if maxNew > 2048 {
		maxNew = 2048
	}
	if len(tokens)+maxNew > ctxLimit {
		available := ctxLimit - len(tokens) - 8
		if available < 32 {
			return "", errors.New("paragraph exceeds translation model context window")
		}
		maxNew = available
	}

	// Prefill prompt in chunks up to NBatch (1024).
	const batchLimit = 1024
	for offset := 0; offset < len(tokens); offset += batchLimit {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		end := offset + batchLimit
		if end > len(tokens) {
			end = len(tokens)
		}
		batch := llama.BatchGetOne(tokens[offset:end])
		if _, err := llama.Decode(s.llamaCtx, batch); err != nil {
			return "", fmt.Errorf("prompt decode failed: %w", err)
		}
	}

	var out strings.Builder
	pieceBuf := make([]byte, 128)
	for generated := 0; generated < maxNew; generated++ {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		tok := llama.SamplerSample(s.sampler, s.llamaCtx, -1)
		if llama.VocabIsEOG(s.vocab, tok) {
			break
		}
		n := llama.TokenToPiece(s.vocab, tok, pieceBuf, 0, false)
		if n > 0 {
			if int(n) > len(pieceBuf) {
				pieceBuf = make([]byte, int(n)+32)
				n = llama.TokenToPiece(s.vocab, tok, pieceBuf, 0, false)
			}
			if n > 0 {
				out.Write(pieceBuf[:n])
			}
		}
		batch := llama.BatchGetOne([]llama.Token{tok})
		if _, err := llama.Decode(s.llamaCtx, batch); err != nil {
			return "", fmt.Errorf("token decode failed: %w", err)
		}
	}

	return strings.TrimSpace(out.String()), nil
}

func translationJobKey(bookID string, sectionKey string) string {
	return strings.TrimSpace(bookID) + "::" + strings.TrimSpace(sectionKey)
}

func (s *TranslationService) registerJob(jobKey string) (context.Context, func()) {
	ctx, cancel := context.WithCancel(context.Background())
	s.jobMu.Lock()
	if prev, ok := s.jobCancels[jobKey]; ok {
		prev()
	}
	s.jobCancels[jobKey] = cancel
	s.jobMu.Unlock()

	cleanup := func() {
		cancel()
		s.jobMu.Lock()
		delete(s.jobCancels, jobKey)
		s.jobMu.Unlock()
	}
	return ctx, cleanup
}

// CancelChapterTranslation cancels an active chapter or EPUB section translation.
func (s *TranslationService) CancelChapterTranslation(bookID string, sectionKey string) bool {
	jobKey := translationJobKey(bookID, sectionKey)
	s.jobMu.Lock()
	cancel, ok := s.jobCancels[jobKey]
	if ok {
		delete(s.jobCancels, jobKey)
	}
	s.jobMu.Unlock()
	if ok && cancel != nil {
		cancel()
		return true
	}
	return false
}

func (s *TranslationService) resolveTranslationCachePath(bookID string, sectionKey string, targetLang string) (string, error) {
	if s.bookshelf == nil {
		return "", errors.New("bookshelf service is not configured")
	}
	cleanID, err := validateBookIDForPath(bookID)
	if err != nil {
		return "", err
	}
	booksDir, err := s.bookshelf.EnsureBooksDir()
	if err != nil {
		return "", err
	}
	bookDir := filepath.Join(booksDir, cleanID)
	langSlug := SanitizeLangSlug(targetLang)
	fileName := HashSourceString(sectionKey)[:32] + ".json"
	rel := filepath.ToSlash(filepath.Join(translationsDirName, langSlug, fileName))
	return resolveWithinDir(bookDir, rel)
}

func (s *TranslationService) readCachedTranslation(
	bookID string,
	sectionKey string,
	targetLang string,
	expectedSourceHash string,
) (ChapterTranslationResult, bool) {
	if strings.TrimSpace(bookID) == "" || strings.TrimSpace(sectionKey) == "" {
		return ChapterTranslationResult{}, false
	}
	cachePath, err := s.resolveTranslationCachePath(bookID, sectionKey, targetLang)
	if err != nil || !fileExists(cachePath) {
		return ChapterTranslationResult{}, false
	}
	raw, err := os.ReadFile(cachePath)
	if err != nil {
		return ChapterTranslationResult{}, false
	}
	var stored storedChapterTranslation
	if err := json.Unmarshal(raw, &stored); err != nil {
		return ChapterTranslationResult{}, false
	}
	if expectedSourceHash != "" && stored.SourceHash != "" && stored.SourceHash != expectedSourceHash {
		return ChapterTranslationResult{}, false
	}
	return ChapterTranslationResult{
		BookID:         stored.BookID,
		SectionKey:     stored.SectionKey,
		TargetLang:     stored.TargetLang,
		ModelName:      stored.ModelName,
		SourceHash:     stored.SourceHash,
		Blocks:         stored.Blocks,
		TranslatedHTML: RenderTranslatedBlocksHTML(stored.Blocks, false),
		BilingualHTML:  RenderTranslatedBlocksHTML(stored.Blocks, true),
		Cached:         true,
		CreatedAt:      stored.CreatedAt,
	}, true
}

func (s *TranslationService) writeCachedTranslation(res ChapterTranslationResult) error {
	if strings.TrimSpace(res.BookID) == "" || strings.TrimSpace(res.SectionKey) == "" {
		return nil
	}
	cachePath, err := s.resolveTranslationCachePath(res.BookID, res.SectionKey, res.TargetLang)
	if err != nil {
		return err
	}
	stored := storedChapterTranslation{
		Version:    1,
		BookID:     res.BookID,
		SectionKey: res.SectionKey,
		TargetLang: res.TargetLang,
		ModelName:  res.ModelName,
		SourceHash: res.SourceHash,
		Blocks:     res.Blocks,
		CreatedAt:  res.CreatedAt,
	}
	return writeJSONAtomic(cachePath, stored)
}

func (s *TranslationService) readOnlineChapterHTML(bookID string, chapterPath string) (string, error) {
	if s.onlineSources == nil {
		return "", errors.New("online sources service is not configured")
	}
	ch, err := s.onlineSources.GetOnlineChapter(bookID, chapterPath, false)
	if err != nil {
		return "", err
	}
	if ch.Error != "" && ch.ContentHTML == "" {
		return "", errors.New(ch.Error)
	}
	return ch.ContentHTML, nil
}

// GetCachedChapterTranslation returns a cached online chapter translation if it matches the current source HTML.
func (s *TranslationService) GetCachedChapterTranslation(
	bookID string,
	chapterPath string,
	targetLang string,
) (ChapterTranslationResult, error) {
	lang := strings.TrimSpace(targetLang)
	if lang == "" {
		lang = s.currentConfig().TargetLanguage
	}
	expectedHash := ""
	if s.onlineSources != nil {
		if htmlStr, err := s.readOnlineChapterHTML(bookID, chapterPath); err == nil && htmlStr != "" {
			expectedHash = HashSourceString(htmlStr)
		}
	}
	if cached, ok := s.readCachedTranslation(bookID, chapterPath, lang, expectedHash); ok {
		return cached, nil
	}
	return ChapterTranslationResult{
		BookID:     bookID,
		SectionKey: chapterPath,
		TargetLang: lang,
		Blocks:     []TranslationBlock{},
		Cached:     false,
	}, nil
}

// GetCachedSectionTranslation returns a cached EPUB section translation if the paragraph digest matches.
func (s *TranslationService) GetCachedSectionTranslation(
	bookID string,
	sectionKey string,
	targetLang string,
	paragraphs []string,
) (ChapterTranslationResult, error) {
	lang := strings.TrimSpace(targetLang)
	if lang == "" {
		lang = s.currentConfig().TargetLanguage
	}
	expectedHash := ""
	if len(paragraphs) > 0 {
		expectedHash = HashParagraphs(paragraphs)
	}
	if cached, ok := s.readCachedTranslation(bookID, sectionKey, lang, expectedHash); ok {
		return cached, nil
	}
	return ChapterTranslationResult{
		BookID:     bookID,
		SectionKey: sectionKey,
		TargetLang: lang,
		Blocks:     []TranslationBlock{},
		Cached:     false,
	}, nil
}

// DeleteChapterTranslation deletes a cached chapter or EPUB section translation from disk.
func (s *TranslationService) DeleteChapterTranslation(bookID string, sectionKey string, targetLang string) error {
	lang := strings.TrimSpace(targetLang)
	if lang == "" {
		lang = s.currentConfig().TargetLanguage
	}
	cachePath, err := s.resolveTranslationCachePath(bookID, sectionKey, lang)
	if err != nil {
		return err
	}
	if err := os.Remove(cachePath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func (s *TranslationService) resolveBookTranslationsDir(bookID string) (string, error) {
	if s.bookshelf == nil {
		return "", errors.New("bookshelf service is not configured")
	}
	cleanID, err := validateBookIDForPath(bookID)
	if err != nil {
		return "", err
	}
	booksDir, err := s.bookshelf.EnsureBooksDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(booksDir, cleanID, translationsDirName), nil
}

// CountBookTranslations returns how many cached chapter/section translation files exist for a book.
func (s *TranslationService) CountBookTranslations(bookID string) (int, error) {
	if strings.TrimSpace(bookID) == "" {
		return 0, nil
	}
	dir, err := s.resolveBookTranslationsDir(bookID)
	if err != nil {
		return 0, err
	}
	info, err := os.Stat(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return 0, nil
		}
		return 0, err
	}
	if !info.IsDir() {
		return 0, nil
	}
	count := 0
	walkErr := filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !d.IsDir() && strings.HasSuffix(strings.ToLower(d.Name()), ".json") {
			count++
		}
		return nil
	})
	if walkErr != nil {
		return count, walkErr
	}
	return count, nil
}

// DeleteAllBookTranslations removes all cached translations for a book across all chapters and languages.
func (s *TranslationService) DeleteAllBookTranslations(bookID string) (int, error) {
	if strings.TrimSpace(bookID) == "" {
		return 0, nil
	}
	count, err := s.CountBookTranslations(bookID)
	if err != nil {
		return 0, err
	}
	dir, err := s.resolveBookTranslationsDir(bookID)
	if err != nil {
		return 0, err
	}
	if err := os.RemoveAll(dir); err != nil && !errors.Is(err, os.ErrNotExist) {
		return 0, fmt.Errorf("failed to remove book translations: %w", err)
	}
	return count, nil
}

func (s *TranslationService) runBlockTranslation(
	bookID string,
	sectionKey string,
	targetLang string,
	sourceHash string,
	blocks []TranslationBlock,
	force bool,
) (ChapterTranslationResult, error) {
	lang := strings.TrimSpace(targetLang)
	if lang == "" {
		lang = s.currentConfig().TargetLanguage
	}

	if !force {
		if cached, ok := s.readCachedTranslation(bookID, sectionKey, lang, sourceHash); ok {
			return cached, nil
		}
	}

	status := s.GetTranslationStatus()
	if !status.Ready && s.translateBlockFn == nil {
		return ChapterTranslationResult{
			BookID:     bookID,
			SectionKey: sectionKey,
			TargetLang: lang,
			Blocks:     []TranslationBlock{},
			ErrorCode:  "TRANSLATION_NOT_READY",
			Error:      "Translation runtime or model is not installed. Configure it in Settings → Translation.",
		}, nil
	}

	jobKey := translationJobKey(bookID, sectionKey)
	ctx, cleanup := s.registerJob(jobKey)
	defer cleanup()

	totalTranslatable := 0
	for _, blk := range blocks {
		if blk.Translatable {
			totalTranslatable++
		}
	}

	outBlocks := make([]TranslationBlock, len(blocks))
	copy(outBlocks, blocks)

	completed := 0
	for i := range outBlocks {
		if !outBlocks[i].Translatable {
			continue
		}
		if err := ctx.Err(); err != nil {
			s.emit(EventTranslationChapterProgress, TranslationChapterProgress{
				JobKey:     jobKey,
				BookID:     bookID,
				SectionKey: sectionKey,
				TargetLang: lang,
				Index:      i,
				Completed:  completed,
				Total:      totalTranslatable,
				Done:       true,
				Cancelled:  true,
			})
			return ChapterTranslationResult{
				BookID:         bookID,
				SectionKey:     sectionKey,
				TargetLang:     lang,
				ModelName:      status.Model.ModelName,
				SourceHash:     sourceHash,
				Blocks:         outBlocks,
				TranslatedHTML: RenderTranslatedBlocksHTML(outBlocks, false),
				BilingualHTML:  RenderTranslatedBlocksHTML(outBlocks, true),
				Cancelled:      true,
			}, nil
		}

		translated, err := s.translateSingleBlock(ctx, status, outBlocks[i].OriginalText, lang)
		if err != nil {
			if errors.Is(err, context.Canceled) {
				s.emit(EventTranslationChapterProgress, TranslationChapterProgress{
					JobKey:     jobKey,
					BookID:     bookID,
					SectionKey: sectionKey,
					TargetLang: lang,
					Index:      i,
					Completed:  completed,
					Total:      totalTranslatable,
					Done:       true,
					Cancelled:  true,
				})
				return ChapterTranslationResult{
					BookID:         bookID,
					SectionKey:     sectionKey,
					TargetLang:     lang,
					ModelName:      status.Model.ModelName,
					SourceHash:     sourceHash,
					Blocks:         outBlocks,
					TranslatedHTML: RenderTranslatedBlocksHTML(outBlocks, false),
					BilingualHTML:  RenderTranslatedBlocksHTML(outBlocks, true),
					Cancelled:      true,
				}, nil
			}
			s.emit(EventTranslationChapterProgress, TranslationChapterProgress{
				JobKey:     jobKey,
				BookID:     bookID,
				SectionKey: sectionKey,
				TargetLang: lang,
				Index:      i,
				Completed:  completed,
				Total:      totalTranslatable,
				Done:       true,
				Error:      err.Error(),
			})
			return ChapterTranslationResult{
				BookID:     bookID,
				SectionKey: sectionKey,
				TargetLang: lang,
				Blocks:     outBlocks,
				ErrorCode:  "TRANSLATION_FAILED",
				Error:      err.Error(),
			}, nil
		}

		outBlocks[i].TranslatedText = translated
		completed++
		s.emit(EventTranslationChapterProgress, TranslationChapterProgress{
			JobKey:         jobKey,
			BookID:         bookID,
			SectionKey:     sectionKey,
			TargetLang:     lang,
			Index:          i,
			Completed:      completed,
			Total:          totalTranslatable,
			TranslatedText: translated,
			Done:           completed >= totalTranslatable,
		})
	}

	modelName := status.Model.ModelName
	if modelName == "" {
		modelName = DefaultManagedModelName
	}

	result := ChapterTranslationResult{
		BookID:         bookID,
		SectionKey:     sectionKey,
		TargetLang:     lang,
		ModelName:      modelName,
		SourceHash:     sourceHash,
		Blocks:         outBlocks,
		TranslatedHTML: RenderTranslatedBlocksHTML(outBlocks, false),
		BilingualHTML:  RenderTranslatedBlocksHTML(outBlocks, true),
		Cached:         false,
		CreatedAt:      time.Now().UnixMilli(),
	}

	if err := s.writeCachedTranslation(result); err != nil {
		// Non-fatal: still return the freshly translated chapter even if caching failed.
		result.Cached = false
	}

	return result, nil
}

// TranslateOnlineChapter translates a cached online novel chapter paragraph-by-paragraph,
// emitting progress events and persisting the result to disk.
func (s *TranslationService) TranslateOnlineChapter(
	bookID string,
	chapterPath string,
	targetLang string,
	force bool,
) (ChapterTranslationResult, error) {
	if strings.TrimSpace(bookID) == "" || strings.TrimSpace(chapterPath) == "" {
		return ChapterTranslationResult{}, errors.New("bookID and chapterPath are required")
	}

	htmlStr, err := s.readOnlineChapterHTML(bookID, chapterPath)
	if err != nil {
		return ChapterTranslationResult{
			BookID:     bookID,
			SectionKey: chapterPath,
			TargetLang: targetLang,
			Blocks:     []TranslationBlock{},
			ErrorCode:  "CHAPTER_UNAVAILABLE",
			Error:      err.Error(),
		}, nil
	}

	sourceHash := HashSourceString(htmlStr)
	blocks := ExtractTranslatableBlocks(htmlStr)
	return s.runBlockTranslation(bookID, chapterPath, targetLang, sourceHash, blocks, force)
}

// TranslateSectionParagraphs translates an ordered slice of paragraph strings extracted from an EPUB section.
// When bookID is non-empty, results are cached on disk keyed by sectionKey, targetLang, and paragraph digest.
func (s *TranslationService) TranslateSectionParagraphs(
	bookID string,
	sectionKey string,
	targetLang string,
	paragraphs []string,
	force bool,
) (ChapterTranslationResult, error) {
	if strings.TrimSpace(sectionKey) == "" {
		return ChapterTranslationResult{}, errors.New("sectionKey is required")
	}

	blocks := make([]TranslationBlock, len(paragraphs))
	for i, p := range paragraphs {
		norm := normalizeBlockText(p)
		blocks[i] = TranslationBlock{
			Index:        i,
			Tag:          "p",
			OriginalText: norm,
			OriginalHTML: "<p>" + html.EscapeString(norm) + "</p>",
			Translatable: norm != "",
		}
	}

	sourceHash := HashParagraphs(paragraphs)
	return s.runBlockTranslation(bookID, sectionKey, targetLang, sourceHash, blocks, force)
}
