package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/hybridgroup/yzma/pkg/download"
	"github.com/hybridgroup/yzma/pkg/llama"
	"github.com/hybridgroup/yzma/pkg/mtmd"
)

const (
	LLMSlotTranslation = "translation"
	LLMSlotTTS         = "tts"
)

// LLMModelStateEvent is emitted over Wails events when any local llama.cpp model loads or unloads.
type LLMModelStateEvent struct {
	Loaded            bool `json:"loaded"`
	TranslationLoaded bool `json:"translationLoaded"`
	TTSLoaded         bool `json:"ttsLoaded"`
}

// LLMRuntimeCheckResult reports whether the shared llama.cpp + libmtmd library is installed.
type LLMRuntimeCheckResult struct {
	Installed         bool     `json:"installed"`
	Version           string   `json:"version"`
	Backend           string   `json:"backend"`
	LibDir            string   `json:"libDir"`
	AvailableBackends []string `json:"availableBackends"`
	SupportsAudioGen  bool     `json:"supportsAudioGen"`
	Error             string   `json:"error"`
}

// LLMStatusResult is the combined status of the shared local LLM runtime and loaded model slots.
type LLMStatusResult struct {
	Runtime           LLMRuntimeCheckResult `json:"runtime"`
	Config            LLMConfig             `json:"config"`
	ModelLoaded       bool                  `json:"modelLoaded"`
	TranslationLoaded bool                  `json:"translationLoaded"`
	TTSLoaded         bool                  `json:"ttsLoaded"`
}

// CustomModelValidationResult reports the result of checking a user-supplied .gguf file path.
type CustomModelValidationResult struct {
	Valid     bool   `json:"valid"`
	SizeBytes int64  `json:"sizeBytes"`
	Error     string `json:"error"`
}

type llmModelSlot struct {
	id        string
	loaded    bool
	unloadFn  func() bool // must acquire/assume inference lock or be called while inferMu is held
	idleTimer *time.Timer
}

// LLMRuntimeService owns the shared process-global yzma (libllama + libmtmd) runtime,
// download serialization, inference mutex, and model slot idle-timeout lifecycle shared
// between TranslationService and TTSService.
type LLMRuntimeService struct {
	configService *ConfigService
	httpClient    *http.Client

	llmDir    string
	libDir    string
	modelsDir string

	emitMu    sync.RWMutex
	emitEvent func(name string, data any)

	dlMu     sync.Mutex
	dlActive bool
	dlCancel context.CancelFunc

	// Shared inference mutex so translation and TTS do not contend for GPU/CPU memory simultaneously.
	inferMu sync.Mutex

	libMu          sync.Mutex
	llamaLibLoaded bool
	mtmdLibLoaded  bool
	loadedLibDir   string

	slotsMu sync.Mutex
	slots   map[string]*llmModelSlot

	// Testable hooks (injected in unit tests so tests are 100% offline with zero downloads)
	installRuntimeFn func(ctx context.Context, libDir string, backend string) error
	detectBackendsFn func() []string
}

func getLLMDir() (string, error) {
	configDir, err := getConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(configDir, LLMDirName), nil
}

// NewLLMRuntimeServiceWithConfig initializes LLMRuntimeService backed by ~/.theia-reader/llm.
func NewLLMRuntimeServiceWithConfig(configService *ConfigService) (*LLMRuntimeService, error) {
	dir, err := getLLMDir()
	if err != nil {
		return nil, err
	}
	return NewLLMRuntimeServiceWithDir(dir, configService)
}

// NewLLMRuntimeServiceWithDir initializes LLMRuntimeService using a custom base directory (also used by tests).
func NewLLMRuntimeServiceWithDir(llmDir string, configService *ConfigService) (*LLMRuntimeService, error) {
	if err := os.MkdirAll(llmDir, 0755); err != nil {
		return nil, fmt.Errorf("failed to create llm directory: %w", err)
	}
	return &LLMRuntimeService{
		configService: configService,
		httpClient:    &http.Client{Timeout: 0},
		llmDir:        llmDir,
		libDir:        filepath.Join(llmDir, "lib"),
		modelsDir:     filepath.Join(llmDir, "models"),
		slots:         make(map[string]*llmModelSlot),
	}, nil
}

// AttachLLMEventEmitter connects a Wails event emitter without exposing a func-typed method on the service.
func AttachLLMEventEmitter(svc *LLMRuntimeService, fn func(name string, data any)) {
	if svc == nil {
		return
	}
	svc.emitMu.Lock()
	svc.emitEvent = fn
	svc.emitMu.Unlock()
}

func (r *LLMRuntimeService) emit(name string, data any) {
	r.emitMu.RLock()
	fn := r.emitEvent
	r.emitMu.RUnlock()
	if fn != nil {
		fn(name, data)
	}
}

// CurrentConfig returns the normalized shared LLM configuration.
func (r *LLMRuntimeService) CurrentConfig() LLMConfig {
	if r.configService != nil {
		return NormalizeLLMConfig(r.configService.GetConfigData().LLM)
	}
	return DefaultLLMConfig()
}

// GetLLMDir returns the root directory holding shared llama.cpp runtime libraries and local models.
func (r *LLMRuntimeService) GetLLMDir() string {
	return r.llmDir
}

// LibDir returns ~/.theia-reader/llm/lib.
func (r *LLMRuntimeService) LibDir() string {
	return r.libDir
}

// ModelsSubdir returns ~/.theia-reader/llm/models/<subdir>.
func (r *LLMRuntimeService) ModelsSubdir(subdir string) string {
	return filepath.Join(r.modelsDir, subdir)
}

func (r *LLMRuntimeService) availableBackends() []string {
	if r.detectBackendsFn != nil {
		return r.detectBackendsFn()
	}
	return detectHostBackends()
}

// runtimeVersionSupportsKokoro reports whether an installed llama.cpp tag supports Kokoro-82M (added in v1.1.0 / b12774).
func runtimeVersionSupportsKokoro(version string) bool {
	v := strings.TrimSpace(version)
	if v == "" {
		return true
	}
	if strings.HasPrefix(v, "b") {
		if n, err := strconv.Atoi(strings.TrimPrefix(v, "b")); err == nil {
			return n >= 12700
		}
	}
	if strings.HasPrefix(v, "v") {
		parts := strings.Split(strings.TrimPrefix(v, "v"), ".")
		if len(parts) >= 2 {
			maj, err1 := strconv.Atoi(parts[0])
			min, err2 := strconv.Atoi(parts[1])
			if err1 == nil && err2 == nil {
				return maj > 1 || (maj == 1 && min >= 1)
			}
		}
	}
	return true
}

// CheckRuntime checks whether the shared llama.cpp libraries are installed in ~/.theia-reader/llm/lib.
func (r *LLMRuntimeService) CheckRuntime() LLMRuntimeCheckResult {
	cfg := r.CurrentConfig()
	res := LLMRuntimeCheckResult{
		Installed:         false,
		Backend:           cfg.Backend,
		LibDir:            r.libDir,
		AvailableBackends: r.availableBackends(),
	}

	if download.AlreadyInstalled(r.libDir) {
		res.Installed = true
		if rec, err := download.ReadInstallRecord(r.libDir); err == nil && rec != nil {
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
		// Check whether installed llama.cpp runtime is new enough for Kokoro-82M (v1.1.0 / b12774+).
		if !runtimeVersionSupportsKokoro(res.Version) {
			res.SupportsAudioGen = false
			res.Error = fmt.Sprintf("Installed llama.cpp runtime (%s) predates Kokoro-82M support. Click Update Runtime in Settings → Local AI to install %s.", res.Version, PinnedLlamaVersion)
		} else if findLlamaServerBinary(r.libDir) != "" {
			res.SupportsAudioGen = true
		} else {
			r.libMu.Lock()
			mtmdLoaded := r.mtmdLibLoaded
			r.libMu.Unlock()
			if mtmdLoaded {
				_, err := mtmd.HelperGenAudioInputDefault()
				res.SupportsAudioGen = !errors.Is(err, mtmd.ErrNoGenAudio)
			} else {
				res.SupportsAudioGen = true
			}
		}
	}

	return res
}

// GetLLMStatus returns the shared runtime readiness, config, and currently loaded model slots.
func (r *LLMRuntimeService) GetLLMStatus() LLMStatusResult {
	rt := r.CheckRuntime()
	cfg := r.CurrentConfig()

	r.slotsMu.Lock()
	trLoaded := r.slots[LLMSlotTranslation] != nil && r.slots[LLMSlotTranslation].loaded
	ttsLoaded := r.slots[LLMSlotTTS] != nil && r.slots[LLMSlotTTS].loaded
	r.slotsMu.Unlock()

	return LLMStatusResult{
		Runtime:           rt,
		Config:            cfg,
		ModelLoaded:       trLoaded || ttsLoaded,
		TranslationLoaded: trLoaded,
		TTSLoaded:         ttsLoaded,
	}
}

// ValidateCustomGGUFPath validates that a user-supplied file exists and has a valid GGUF magic header.
func (r *LLMRuntimeService) ValidateCustomGGUFPath(path string) CustomModelValidationResult {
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

// AcquireDownload ensures only one runtime/model download runs at a time and hooks CancelDownload().
func (r *LLMRuntimeService) AcquireDownload() (context.Context, func(), error) {
	r.dlMu.Lock()
	if r.dlActive {
		r.dlMu.Unlock()
		return nil, nil, errors.New("another download is already in progress")
	}
	ctx, cancel := context.WithCancel(context.Background())
	r.dlActive = true
	r.dlCancel = cancel
	r.dlMu.Unlock()

	release := func() {
		cancel()
		r.dlMu.Lock()
		r.dlActive = false
		r.dlCancel = nil
		r.dlMu.Unlock()
	}
	return ctx, release, nil
}

// CancelDownload aborts any active runtime or model download.
func (r *LLMRuntimeService) CancelDownload() bool {
	r.dlMu.Lock()
	cancel := r.dlCancel
	r.dlMu.Unlock()
	if cancel != nil {
		cancel()
		return true
	}
	return false
}

// EmitDownloadProgress broadcasts a download progress event over Wails.
func (r *LLMRuntimeService) EmitDownloadProgress(p LLMDownloadProgress) {
	r.emit(EventLLMDownloadProgress, p)
}

// DownloadManagedFiles downloads one or more GGUF files sequentially with unified weighted progress.
func (r *LLMRuntimeService) DownloadManagedFiles(
	ctx context.Context,
	kind string,
	specs []ManagedModelFileSpec,
) error {
	var totalBytes int64
	for _, s := range specs {
		totalBytes += s.ExpectedBytes
	}
	var completedBytes int64
	for _, s := range specs {
		n, err := downloadGGUFFile(ctx, r.httpClient, s, kind, completedBytes, totalBytes, func(p LLMDownloadProgress) {
			r.EmitDownloadProgress(p)
		})
		if err != nil {
			return err
		}
		completedBytes += n
	}
	return nil
}

// InstallRuntime downloads the pinned llama.cpp shared library into ~/.theia-reader/llm/lib.
func (r *LLMRuntimeService) InstallRuntime(backend string) (LLMRuntimeCheckResult, error) {
	normBackend := NormalizeLLMConfig(LLMConfig{Backend: backend}).Backend

	ctx, release, err := r.AcquireDownload()
	if err != nil {
		return r.CheckRuntime(), err
	}
	defer release()

	// Unload all active models before modifying shared libraries.
	r.UnloadAllModels()

	llmLog := slog.Default().With("component", "llm")
	llmLog.Info("installing llama.cpp runtime", "backend", normBackend, "libDir", r.libDir)

	if r.configService != nil {
		cfg := r.CurrentConfig()
		cfg.Backend = normBackend
		_ = r.configService.SetLLMConfig(cfg)
	}

	if r.installRuntimeFn != nil {
		err = r.installRuntimeFn(ctx, r.libDir, normBackend)
	} else {
		err = defaultInstallLlamaRuntime(ctx, r.libDir, normBackend, func(p LLMDownloadProgress) {
			r.EmitDownloadProgress(p)
		})
	}

	if err != nil {
		llmLog.Error("failed to install llama.cpp runtime", "backend", normBackend, "err", err)
		r.EmitDownloadProgress(LLMDownloadProgress{
			Kind:   "runtime",
			Active: false,
			Error:  err.Error(),
		})
		res := r.CheckRuntime()
		res.Error = err.Error()
		return res, err
	}

	llmLog.Info("llama.cpp runtime installed", "backend", normBackend)
	r.EmitDownloadProgress(LLMDownloadProgress{
		Kind:    "runtime",
		Active:  false,
		Percent: 100,
		Message: "Runtime installed",
	})
	return r.CheckRuntime(), nil
}

// LockInference acquires the shared inference mutex used by Translation and TTS.
func (r *LLMRuntimeService) LockInference() {
	r.inferMu.Lock()
}

// UnlockInference releases the shared inference mutex.
func (r *LLMRuntimeService) UnlockInference() {
	r.inferMu.Unlock()
}

// EnsureLibraryLoaded loads libllama (and optionally libmtmd) once for the process.
// Callers must hold the inference lock (LockInference).
func (r *LLMRuntimeService) EnsureLibraryLoaded(needMTMD bool) error {
	r.libMu.Lock()
	defer r.libMu.Unlock()

	if !r.llamaLibLoaded || r.loadedLibDir != r.libDir {
		if err := llama.Load(r.libDir); err != nil {
			return fmt.Errorf("failed to load llama.cpp shared library from %s: %w", r.libDir, err)
		}
		llama.LogSet(llama.LogSilent())
		if err := llama.Init(); err != nil {
			return fmt.Errorf("failed to initialize llama.cpp backend: %w", err)
		}
		r.llamaLibLoaded = true
		r.loadedLibDir = r.libDir
	}

	if needMTMD && !r.mtmdLibLoaded {
		if err := mtmd.Load(r.libDir); err != nil {
			return fmt.Errorf("failed to load libmtmd shared library from %s: %w", r.libDir, err)
		}
		mtmd.LogSet(llama.LogSilent())
		r.mtmdLibLoaded = true
	}

	return nil
}

// RegisterSlot registers a model consumer (e.g. translation or tts) with its unload callback.
// The unloadFn will be invoked while the shared inference lock is held.
func (r *LLMRuntimeService) RegisterSlot(id string, unloadFn func() bool) {
	r.slotsMu.Lock()
	defer r.slotsMu.Unlock()
	r.slots[id] = &llmModelSlot{
		id:       id,
		unloadFn: unloadFn,
	}
}

// SetSlotLoaded updates a slot's loaded status and emits unified llm:model-state events.
func (r *LLMRuntimeService) SetSlotLoaded(id string, loaded bool) {
	r.slotsMu.Lock()
	slot := r.slots[id]
	if slot == nil {
		slot = &llmModelSlot{id: id}
		r.slots[id] = slot
	}
	changed := slot.loaded != loaded
	slot.loaded = loaded
	if !loaded && slot.idleTimer != nil {
		slot.idleTimer.Stop()
		slot.idleTimer = nil
	}
	trLoaded := r.slots[LLMSlotTranslation] != nil && r.slots[LLMSlotTranslation].loaded
	ttsLoaded := r.slots[LLMSlotTTS] != nil && r.slots[LLMSlotTTS].loaded
	r.slotsMu.Unlock()

	if changed {
		r.emit(EventLLMModelState, LLMModelStateEvent{
			Loaded:            trLoaded || ttsLoaded,
			TranslationLoaded: trLoaded,
			TTSLoaded:         ttsLoaded,
		})
	}
}

// TouchSlot resets the idle auto-unload timer for the given model slot based on LLMConfig.IdleTimeoutMinutes.
func (r *LLMRuntimeService) TouchSlot(id string) {
	mins := r.CurrentConfig().IdleTimeoutMinutes
	r.slotsMu.Lock()
	defer r.slotsMu.Unlock()

	slot := r.slots[id]
	if slot == nil {
		return
	}
	if slot.idleTimer != nil {
		slot.idleTimer.Stop()
		slot.idleTimer = nil
	}
	if mins <= 0 || !slot.loaded {
		return
	}
	slot.idleTimer = time.AfterFunc(time.Duration(mins)*time.Minute, func() {
		r.UnloadModelSlot(id)
	})
}

// RefreshIdleTimers re-applies IdleTimeoutMinutes to all currently loaded model slots.
func (r *LLMRuntimeService) RefreshIdleTimers() {
	r.slotsMu.Lock()
	ids := make([]string, 0, len(r.slots))
	for id, slot := range r.slots {
		if slot.loaded {
			ids = append(ids, id)
		}
	}
	r.slotsMu.Unlock()

	for _, id := range ids {
		r.TouchSlot(id)
	}
}

// UnloadModelSlot unloads a single named model slot ("translation" or "tts").
func (r *LLMRuntimeService) UnloadModelSlot(id string) bool {
	r.LockInference()
	defer r.UnlockInference()
	return r.unloadSlotLocked(id)
}

func (r *LLMRuntimeService) unloadSlotLocked(id string) bool {
	r.slotsMu.Lock()
	slot := r.slots[id]
	var fn func() bool
	if slot != nil {
		if slot.idleTimer != nil {
			slot.idleTimer.Stop()
			slot.idleTimer = nil
		}
		fn = slot.unloadFn
	}
	r.slotsMu.Unlock()

	if fn == nil {
		return false
	}
	return fn()
}

// UnloadAllModels frees all currently loaded local LLM models (Translation and TTS) from memory.
func (r *LLMRuntimeService) UnloadAllModels() bool {
	r.LockInference()
	defer r.UnlockInference()

	r.slotsMu.Lock()
	ids := make([]string, 0, len(r.slots))
	for id := range r.slots {
		ids = append(ids, id)
	}
	r.slotsMu.Unlock()

	unloadedAny := false
	for _, id := range ids {
		if r.unloadSlotLocked(id) {
			unloadedAny = true
		}
	}
	return unloadedAny
}

// Close cancels downloads, unloads all active model slots, and shuts down libllama cleanly.
func (r *LLMRuntimeService) Close() {
	r.CancelDownload()
	r.UnloadAllModels()

	r.LockInference()
	defer r.UnlockInference()

	r.libMu.Lock()
	if r.llamaLibLoaded {
		llama.Close()
		r.llamaLibLoaded = false
		r.mtmdLibLoaded = false
		r.loadedLibDir = ""
	}
	r.libMu.Unlock()
}
