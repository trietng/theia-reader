package service

import (
	"bytes"
	"container/list"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/hybridgroup/yzma/pkg/llama"
	"github.com/hybridgroup/yzma/pkg/mtmd"
)

const (
	// DefaultTTSModelName is the managed Kokoro-82M F32 GGUF backbone from ggml-org/Kokoro-82M-GGUF.
	DefaultTTSModelName = "Kokoro-82M-F32.gguf"
	// DefaultTTSModelURL is the verified Hugging Face URL for Kokoro-82M-F32.gguf.
	DefaultTTSModelURL = "https://huggingface.co/ggml-org/Kokoro-82M-GGUF/resolve/main/Kokoro-82M-F32.gguf"
	// DefaultTTSModelSHA256 is the verified Hugging Face LFS SHA-256 for Kokoro-82M-F32.gguf.
	DefaultTTSModelSHA256 = "be19298184f1a2577eb20e4689f1e2b315cbf474c39e113f192991fef3c85c6e"
	// DefaultTTSModelBytes is the exact byte size of Kokoro-82M-F32.gguf (~58.9 MB).
	DefaultTTSModelBytes int64 = 61774240

	// DefaultTTSMMProjName is the managed Kokoro-82M F16 multimodal projector + voice pack GGUF.
	DefaultTTSMMProjName = "mmproj-Kokoro-82M-F16.gguf"
	// DefaultTTSMMProjURL is the verified Hugging Face URL for mmproj-Kokoro-82M-F16.gguf.
	DefaultTTSMMProjURL = "https://huggingface.co/ggml-org/Kokoro-82M-GGUF/resolve/main/mmproj-Kokoro-82M-F16.gguf"
	// DefaultTTSMMProjSHA256 is the verified Hugging Face LFS SHA-256 for mmproj-Kokoro-82M-F16.gguf.
	DefaultTTSMMProjSHA256 = "071d20f53b7c5d64b08a24bff5dfb77c2ea0df843a7c6c2356998a735ec6929d"
	// DefaultTTSMMProjBytes is the exact byte size of mmproj-Kokoro-82M-F16.gguf (~198.8 MB).
	DefaultTTSMMProjBytes int64 = 208456512

	// DefaultTTSManagedTotalBytes is the combined size of both managed Kokoro-82M GGUF files (~257.7 MB).
	DefaultTTSManagedTotalBytes = DefaultTTSModelBytes + DefaultTTSMMProjBytes

	// DefaultTTSVoice is the default preset voice for managed Kokoro-82M (American English).
	DefaultTTSVoice = "af_heart"

	ttsCacheMaxEntries     = 24
	ttsDefaultBackboneTemp = 0.8
	ttsDefaultTopK         = 40
	ttsDefaultTopP         = 0.95
	ttsDefaultMinP         = 0.05
)

// DefaultKokoroEnglishVoices lists all 28 English voices packed in ggml-org/Kokoro-82M-GGUF
// (11 American Female, 9 American Male, 4 British Female, 4 British Male), with af_heart first.
var DefaultKokoroEnglishVoices = []string{
	"af_heart",
	"af_alloy",
	"af_aoede",
	"af_bella",
	"af_jessica",
	"af_kore",
	"af_nicole",
	"af_nova",
	"af_river",
	"af_sarah",
	"af_sky",
	"am_adam",
	"am_echo",
	"am_eric",
	"am_fenrir",
	"am_liam",
	"am_michael",
	"am_onyx",
	"am_puck",
	"am_santa",
	"bf_alice",
	"bf_emma",
	"bf_isabella",
	"bf_lily",
	"bm_daniel",
	"bm_fable",
	"bm_george",
	"bm_lewis",
}

// TTSModelCheckResult reports whether a valid TTS model + mmproj GGUF pair is available.
type TTSModelCheckResult struct {
	Ready             bool   `json:"ready"`
	Source            string `json:"source"` // "custom" | "managed" | "none"
	ModelPath         string `json:"modelPath"`
	ModelName         string `json:"modelName"`
	MMProjPath        string `json:"mmprojPath"`
	MMProjName        string `json:"mmprojName"`
	SizeBytes         int64  `json:"sizeBytes"`
	CustomModelPath   string `json:"customModelPath"`
	CustomModelValid  bool   `json:"customModelValid"`
	CustomModelError  string `json:"customModelError"`
	CustomMMProjPath  string `json:"customMmprojPath"`
	CustomMMProjValid bool   `json:"customMmprojValid"`
	CustomMMProjError string `json:"customMmprojError"`
	ManagedInstalled  bool   `json:"managedInstalled"`
	ManagedModelName  string `json:"managedModelName"`
	ManagedMMProjName string `json:"managedMmprojName"`
	ManagedSizeBytes  int64  `json:"managedSizeBytes"`
	ModelsDir         string `json:"modelsDir"`
	Error             string `json:"error"`
}

// TTSStatusResult is the combined readiness gate result checked by Settings and Readers.
type TTSStatusResult struct {
	Ready       bool                  `json:"ready"`
	Runtime     LLMRuntimeCheckResult `json:"runtime"`
	Model       TTSModelCheckResult   `json:"model"`
	Config      TTSConfig             `json:"config"`
	ModelLoaded bool                  `json:"modelLoaded"`
	Voices      []string              `json:"voices"`
	EnglishOnly bool                  `json:"englishOnly"`
}

// TTSSynthesizeRequest describes one speech synthesis segment.
type TTSSynthesizeRequest struct {
	JobKey string `json:"jobKey"`
	Text   string `json:"text"`
	Voice  string `json:"voice"`
	Lang   string `json:"lang"`
}

// TTSSynthesizeResult holds synthesized WAV audio (base64) and timing metadata.
type TTSSynthesizeResult struct {
	AudioBase64 string  `json:"audioBase64"`
	SampleRate  int     `json:"sampleRate"`
	DurationSec float64 `json:"durationSec"`
	Cached      bool    `json:"cached"`
	Cancelled   bool    `json:"cancelled"`
	ErrorCode   string  `json:"errorCode"`
	Error       string  `json:"error"`
}

type ttsCacheEntry struct {
	key         string
	audioBase64 string
	sampleRate  int
	durationSec float64
}

type boundedTailBuffer struct {
	mu  sync.Mutex
	buf []byte
	max int
}

func (b *boundedTailBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.buf = append(b.buf, p...)
	if len(b.buf) > b.max {
		b.buf = append([]byte(nil), b.buf[len(b.buf)-b.max:]...)
	}
	return len(p), nil
}

func (b *boundedTailBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return strings.TrimSpace(string(b.buf))
}

// TTSService manages local Read Aloud synthesis via the shared llama.cpp runtime
// (using managed llama-server /tts for full Jinja tts template & G2P support such as
// ggml-org/Kokoro-82M-GGUF, with an in-process yzma libmtmd fallback when llama-server
// is unavailable).
type TTSService struct {
	llmRuntime    *LLMRuntimeService
	configService *ConfigService
	httpClient    *http.Client

	modelsDir string

	jobMu      sync.Mutex
	jobCancels map[string]context.CancelFunc

	// Loaded TTS engine state (guarded by llmRuntime.LockInference + engineMu)
	engineMu         sync.Mutex
	loadedModelPath  string
	loadedMMProjPath string
	loadedBackend    string
	loadedVoices     []string

	// Managed llama-server sidecar process (primary path for Kokoro & templated TTS models)
	serverCmd     *exec.Cmd
	serverBaseURL string
	serverAlive   bool
	serverDone    chan error

	// Direct in-process yzma handles (fallback path when llama-server binary is absent)
	model    llama.Model
	llamaCtx llama.Context
	mtmdCtx  mtmd.Context
	sampler  llama.Sampler

	// Bounded in-memory LRU cache for recent synthesized WAV clips
	cacheMu    sync.Mutex
	cacheOrder *list.List
	cacheMap   map[string]*list.Element

	// Testable hooks (injected in unit tests so tests are 100% offline with zero downloads)
	downloadModelFn func(ctx context.Context, modelDest string, mmprojDest string) error
	synthesizeFn    func(ctx context.Context, text string, voice string, lang string) ([]byte, int, error)
}

// NewTTSServiceWithDeps initializes TTSService backed by the shared LLMRuntimeService.
func NewTTSServiceWithDeps(
	llmRuntime *LLMRuntimeService,
	configService *ConfigService,
) (*TTSService, error) {
	if llmRuntime == nil {
		return nil, errors.New("llmRuntime cannot be nil")
	}
	modelsDir := llmRuntime.ModelsSubdir("tts")
	if err := os.MkdirAll(modelsDir, 0755); err != nil {
		return nil, fmt.Errorf("failed to create tts models directory: %w", err)
	}
	svc := &TTSService{
		llmRuntime:    llmRuntime,
		configService: configService,
		httpClient:    &http.Client{Timeout: 0},
		modelsDir:     modelsDir,
		jobCancels:    make(map[string]context.CancelFunc),
		cacheOrder:    list.New(),
		cacheMap:      make(map[string]*list.Element),
	}
	llmRuntime.RegisterSlot(LLMSlotTTS, svc.unloadEngineLocked)
	return svc, nil
}

func (s *TTSService) currentConfig() TTSConfig {
	if s.configService != nil {
		return NormalizeTTSConfig(s.configService.GetConfigData().TTS)
	}
	return DefaultTTSConfig()
}

// GetTTSModelsDir returns ~/.theia-reader/llm/models/tts.
func (s *TTSService) GetTTSModelsDir() string {
	return s.modelsDir
}

// findLlamaServerBinary locates the llama-server executable installed alongside libllama in libDir.
func findLlamaServerBinary(libDir string) string {
	if strings.TrimSpace(libDir) == "" {
		return ""
	}
	name := "llama-server"
	if runtime.GOOS == "windows" {
		name = "llama-server.exe"
	}
	candidates := []string{
		filepath.Join(libDir, name),
		filepath.Join(libDir, "build", "bin", name),
	}
	for _, p := range candidates {
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
	}
	return ""
}

// filterKokoroEnglishVoices keeps American (a*) and British (b*) English preset voices
// since Kokoro's embedded G2P template operates on English text (other prefixes require raw IPA).
// Orders DefaultTTSVoice ("af_heart") first, then American voices, then British voices.
func filterKokoroEnglishVoices(voices []string) []string {
	if len(voices) == 0 {
		return nil
	}
	var en []string
	for _, v := range voices {
		trimmed := strings.TrimSpace(v)
		if len(trimmed) < 2 {
			continue
		}
		lang := trimmed[0]
		gender := trimmed[1]
		if (lang == 'a' || lang == 'b') && (gender == 'f' || gender == 'm') {
			en = append(en, trimmed)
		}
	}
	if len(en) == 0 {
		return append([]string(nil), voices...)
	}
	sort.Slice(en, func(i, j int) bool {
		if en[i] == DefaultTTSVoice {
			return true
		}
		if en[j] == DefaultTTSVoice {
			return false
		}
		return en[i] < en[j]
	})
	return en
}

// parseWAVSampleRate reads the sample rate from a standard RIFF/WAVE header, defaulting to 24000 Hz.
func parseWAVSampleRate(wav []byte) int {
	if len(wav) >= 28 && string(wav[0:4]) == "RIFF" && string(wav[8:12]) == "WAVE" {
		sr := int(binary.LittleEndian.Uint32(wav[24:28]))
		if sr > 0 {
			return sr
		}
	}
	return 24000
}

// CheckTTSModel checks whether a valid TTS GGUF backbone + mmproj pair (custom or managed Kokoro-82M) is ready.
func (s *TTSService) CheckTTSModel() TTSModelCheckResult {
	cfg := s.currentConfig()
	managedModelPath := filepath.Join(s.modelsDir, DefaultTTSModelName)
	managedMMProjPath := filepath.Join(s.modelsDir, DefaultTTSMMProjName)

	res := TTSModelCheckResult{
		Ready:             false,
		Source:            "none",
		CustomModelPath:   cfg.CustomModelPath,
		CustomMMProjPath:  cfg.CustomMMProjPath,
		ManagedModelName:  DefaultTTSModelName,
		ManagedMMProjName: DefaultTTSMMProjName,
		ManagedSizeBytes:  DefaultTTSManagedTotalBytes,
		ModelsDir:         s.modelsDir,
	}

	mSize, mErr := ValidateGGUFFile(managedModelPath)
	pSize, pErr := ValidateGGUFFile(managedMMProjPath)
	if mErr == nil && pErr == nil {
		res.ManagedInstalled = true
		res.ManagedSizeBytes = mSize + pSize
	}

	if cfg.CustomModelPath != "" || cfg.CustomMMProjPath != "" {
		cmSize, cmErr := ValidateGGUFFile(cfg.CustomModelPath)
		cpSize, cpErr := ValidateGGUFFile(cfg.CustomMMProjPath)
		if cmErr == nil {
			res.CustomModelValid = true
		} else {
			res.CustomModelError = cmErr.Error()
		}
		if cpErr == nil {
			res.CustomMMProjValid = true
		} else {
			res.CustomMMProjError = cpErr.Error()
		}
		if cmErr == nil && cpErr == nil {
			res.Ready = true
			res.Source = "custom"
			res.ModelPath = cfg.CustomModelPath
			res.ModelName = filepath.Base(cfg.CustomModelPath)
			res.MMProjPath = cfg.CustomMMProjPath
			res.MMProjName = filepath.Base(cfg.CustomMMProjPath)
			res.SizeBytes = cmSize + cpSize
			return res
		}
		if cmErr != nil {
			res.Error = "Custom TTS model is invalid: " + cmErr.Error()
		} else if cpErr != nil {
			res.Error = "Custom TTS mmproj projector is invalid: " + cpErr.Error()
		}
		return res
	}

	if res.ManagedInstalled {
		res.Ready = true
		res.Source = "managed"
		res.ModelPath = managedModelPath
		res.ModelName = DefaultTTSModelName
		res.MMProjPath = managedMMProjPath
		res.MMProjName = DefaultTTSMMProjName
		res.SizeBytes = res.ManagedSizeBytes
	}

	return res
}

// GetTTSStatus returns the combined readiness state of the shared runtime and TTS model pair.
func (s *TTSService) GetTTSStatus() TTSStatusResult {
	rt := s.llmRuntime.CheckRuntime()
	mdl := s.CheckTTSModel()
	cfg := s.currentConfig()

	s.engineMu.Lock()
	loaded := (s.serverCmd != nil && s.serverAlive) || (s.model != 0 && s.llamaCtx != 0 && s.mtmdCtx != 0)
	voices := append([]string(nil), s.loadedVoices...)
	s.engineMu.Unlock()

	if len(voices) == 0 && mdl.Source == "managed" && mdl.Ready {
		voices = append([]string(nil), DefaultKokoroEnglishVoices...)
	} else if voices == nil {
		voices = []string{}
	}

	return TTSStatusResult{
		Ready:       rt.Installed && rt.SupportsAudioGen && mdl.Ready,
		Runtime:     rt,
		Model:       mdl,
		Config:      cfg,
		ModelLoaded: loaded,
		Voices:      voices,
		EnglishOnly: mdl.Source != "custom",
	}
}

// DownloadTTSModel downloads both managed ggml-org/Kokoro-82M-GGUF files with SHA-256 verification.
func (s *TTSService) DownloadTTSModel() (TTSModelCheckResult, error) {
	ctx, release, err := s.llmRuntime.AcquireDownload()
	if err != nil {
		return s.CheckTTSModel(), err
	}
	defer release()

	modelDest := filepath.Join(s.modelsDir, DefaultTTSModelName)
	mmprojDest := filepath.Join(s.modelsDir, DefaultTTSMMProjName)

	ttsLog := slog.Default().With("component", "tts")
	ttsLog.Info("downloading managed TTS model pair", "model", DefaultTTSModelName, "mmproj", DefaultTTSMMProjName)

	if s.downloadModelFn != nil {
		err = s.downloadModelFn(ctx, modelDest, mmprojDest)
	} else {
		err = s.llmRuntime.DownloadManagedFiles(ctx, "tts-model", []ManagedModelFileSpec{
			{
				URL:            DefaultTTSModelURL,
				DestPath:       modelDest,
				ExpectedSHA256: DefaultTTSModelSHA256,
				ExpectedBytes:  DefaultTTSModelBytes,
			},
			{
				URL:            DefaultTTSMMProjURL,
				DestPath:       mmprojDest,
				ExpectedSHA256: DefaultTTSMMProjSHA256,
				ExpectedBytes:  DefaultTTSMMProjBytes,
			},
		})
	}

	if err != nil {
		ttsLog.Error("managed TTS model download failed", "err", err)
		s.llmRuntime.EmitDownloadProgress(LLMDownloadProgress{
			Kind:   "tts-model",
			Active: false,
			Error:  err.Error(),
		})
		res := s.CheckTTSModel()
		res.Error = err.Error()
		return res, err
	}

	ttsLog.Info("managed TTS model pair downloaded", "dir", s.modelsDir)
	s.llmRuntime.EmitDownloadProgress(LLMDownloadProgress{
		Kind:       "tts-model",
		Active:     false,
		Downloaded: DefaultTTSManagedTotalBytes,
		Total:      DefaultTTSManagedTotalBytes,
		Percent:    100,
		Message:    "Kokoro-82M ready",
	})
	return s.CheckTTSModel(), nil
}

// DeleteManagedTTSModel deletes the managed Kokoro-82M GGUF backbone and mmproj files to free disk space.
func (s *TTSService) DeleteManagedTTSModel() (TTSModelCheckResult, error) {
	modelPath := filepath.Join(s.modelsDir, DefaultTTSModelName)
	mmprojPath := filepath.Join(s.modelsDir, DefaultTTSMMProjName)

	s.engineMu.Lock()
	isLoaded := (s.loadedModelPath == modelPath || s.loadedMMProjPath == mmprojPath) &&
		((s.serverCmd != nil && s.serverAlive) || s.model != 0)
	s.engineMu.Unlock()
	if isLoaded {
		s.UnloadTTSModel()
	}

	for _, p := range []string{modelPath, modelPath + ".part", mmprojPath, mmprojPath + ".part"} {
		if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
			return s.CheckTTSModel(), fmt.Errorf("failed to delete %s: %w", filepath.Base(p), err)
		}
	}
	s.clearCache()
	return s.CheckTTSModel(), nil
}

// UnloadTTSModel frees the currently loaded TTS model/process from memory.
func (s *TTSService) UnloadTTSModel() bool {
	return s.llmRuntime.UnloadModelSlot(LLMSlotTTS)
}

func (s *TTSService) unloadEngineLocked() bool {
	s.engineMu.Lock()

	hadServer := s.serverCmd != nil
	serverCmd := s.serverCmd
	serverDone := s.serverDone
	s.serverCmd = nil
	s.serverBaseURL = ""
	s.serverAlive = false
	s.serverDone = nil

	hadYzma := s.model != 0 || s.llamaCtx != 0 || s.mtmdCtx != 0
	if s.sampler != 0 {
		llama.SamplerFree(s.sampler)
		s.sampler = 0
	}
	if s.mtmdCtx != 0 {
		mtmd.Free(s.mtmdCtx)
		s.mtmdCtx = 0
	}
	if s.llamaCtx != 0 {
		_ = llama.Free(s.llamaCtx)
		s.llamaCtx = 0
	}
	if s.model != 0 {
		_ = llama.ModelFree(s.model)
		s.model = 0
	}
	s.loadedModelPath = ""
	s.loadedMMProjPath = ""
	s.loadedBackend = ""
	s.loadedVoices = nil
	s.engineMu.Unlock()

	if serverCmd != nil && serverCmd.Process != nil {
		_ = serverCmd.Process.Kill()
		if serverDone != nil {
			select {
			case <-serverDone:
			case <-time.After(2 * time.Second):
			}
		}
	}

	hadModel := hadServer || hadYzma
	if hadModel {
		slog.Default().With("component", "tts").Info("unloaded TTS model from memory")
		s.llmRuntime.SetSlotLoaded(LLMSlotTTS, false)
	}
	return hadModel
}

// Close cancels active TTS jobs and unloads the TTS model slot.
func (s *TTSService) Close() {
	s.CancelAllTTS()
	s.UnloadTTSModel()
	s.clearCache()
}

func (s *TTSService) clearCache() {
	s.cacheMu.Lock()
	s.cacheOrder.Init()
	s.cacheMap = make(map[string]*list.Element)
	s.cacheMu.Unlock()
}

func (s *TTSService) cacheKey(modelPath, mmprojPath, voice, lang, text string) string {
	h := sha256.New()
	_, _ = h.Write([]byte(modelPath))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(mmprojPath))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(voice))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(lang))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(text))
	return hex.EncodeToString(h.Sum(nil))
}

func (s *TTSService) getCached(key string) (ttsCacheEntry, bool) {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	if elem, ok := s.cacheMap[key]; ok {
		s.cacheOrder.MoveToFront(elem)
		return elem.Value.(ttsCacheEntry), true
	}
	return ttsCacheEntry{}, false
}

func (s *TTSService) putCached(entry ttsCacheEntry) {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	if elem, ok := s.cacheMap[entry.key]; ok {
		elem.Value = entry
		s.cacheOrder.MoveToFront(elem)
		return
	}
	elem := s.cacheOrder.PushFront(entry)
	s.cacheMap[entry.key] = elem
	for s.cacheOrder.Len() > ttsCacheMaxEntries {
		back := s.cacheOrder.Back()
		if back == nil {
			break
		}
		evicted := back.Value.(ttsCacheEntry)
		delete(s.cacheMap, evicted.key)
		s.cacheOrder.Remove(back)
	}
}

func (s *TTSService) registerJob(jobKey string) (context.Context, func()) {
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

// CancelTTS cancels an in-flight TTS synthesis job by key.
func (s *TTSService) CancelTTS(jobKey string) bool {
	s.jobMu.Lock()
	cancel, ok := s.jobCancels[strings.TrimSpace(jobKey)]
	s.jobMu.Unlock()
	if ok && cancel != nil {
		cancel()
		return true
	}
	return false
}

// CancelAllTTS cancels all in-flight TTS synthesis jobs.
func (s *TTSService) CancelAllTTS() {
	s.jobMu.Lock()
	for k, cancel := range s.jobCancels {
		cancel()
		delete(s.jobCancels, k)
	}
	s.jobMu.Unlock()
}

// SanitizeTTSText normalizes smart typography and strips control/symbol characters before TTS phonemization.
func SanitizeTTSText(raw string) string {
	replacer := strings.NewReplacer(
		"\u2018", "'",
		"\u2019", "'",
		"\u201c", "\"",
		"\u201d", "\"",
		"\u2013", "-",
		"\u2014", ", ",
		"\u2026", "...",
		"\u00a0", " ",
	)
	normalized := replacer.Replace(raw)

	var b strings.Builder
	b.Grow(len(normalized))
	prevSpace := true
	for _, r := range normalized {
		if unicode.IsSpace(r) {
			if !prevSpace {
				b.WriteByte(' ')
				prevSpace = true
			}
			continue
		}
		if unicode.IsControl(r) || unicode.Is(unicode.So, r) {
			continue
		}
		b.WriteRune(r)
		prevSpace = false
	}
	return strings.TrimSpace(b.String())
}

func allocateLoopbackPort() (int, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer ln.Close()
	addr, ok := ln.Addr().(*net.TCPAddr)
	if !ok {
		return 0, errors.New("unexpected loopback listener address")
	}
	return addr.Port, nil
}

func (s *TTSService) fetchServerVoices(ctx context.Context, baseURL string, isManaged bool) []string {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/props", nil)
	if err != nil {
		return nil
	}
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	var payload struct {
		Voices []json.RawMessage `json:"voices"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil
	}
	var voices []string
	for _, raw := range payload.Voices {
		var name string
		if err := json.Unmarshal(raw, &name); err == nil && name != "" {
			voices = append(voices, name)
			continue
		}
		var obj struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		}
		if err := json.Unmarshal(raw, &obj); err == nil {
			if obj.ID != "" {
				voices = append(voices, obj.ID)
			} else if obj.Name != "" {
				voices = append(voices, obj.Name)
			}
		}
	}
	if isManaged {
		return filterKokoroEnglishVoices(voices)
	}
	return voices
}

func (s *TTSService) ensureServerLoadedLocked(ctx context.Context, status TTSStatusResult, serverBin string) error {
	targetModelPath := status.Model.ModelPath
	targetMMProjPath := status.Model.MMProjPath
	targetBackend := status.Runtime.Backend

	s.engineMu.Lock()
	alreadyMatches := s.serverCmd != nil &&
		s.serverAlive &&
		s.serverBaseURL != "" &&
		s.loadedModelPath == targetModelPath &&
		s.loadedMMProjPath == targetMMProjPath &&
		s.loadedBackend == targetBackend
	s.engineMu.Unlock()

	if alreadyMatches {
		return nil
	}

	s.unloadEngineLocked()

	port, err := allocateLoopbackPort()
	if err != nil {
		return fmt.Errorf("failed to allocate loopback port for llama-server: %w", err)
	}

	args := []string{
		"-m", targetModelPath,
		"--mmproj", targetMMProjPath,
		"--host", "127.0.0.1",
		"--port", fmt.Sprintf("%d", port),
		"--no-webui",
	}
	if targetBackend == "cpu" {
		args = append(args, "-ngl", "0", "--no-mmproj-offload")
	} else {
		args = append(args, "-ngl", "99")
	}

	cmd := exec.Command(serverBin, args...)
	cmd.Dir = filepath.Dir(serverBin)
	configureHiddenCommand(cmd)

	stderrTail := &boundedTailBuffer{max: 4096}
	cmd.Stdout = io.Discard
	cmd.Stderr = stderrTail

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("failed to start llama-server for TTS: %w", err)
	}

	doneCh := make(chan error, 1)
	go func() {
		err := cmd.Wait()
		s.engineMu.Lock()
		if s.serverCmd == cmd {
			s.serverAlive = false
		}
		s.engineMu.Unlock()
		doneCh <- err
		close(doneCh)
	}()

	baseURL := fmt.Sprintf("http://127.0.0.1:%d", port)
	deadline := time.Now().Add(45 * time.Second)
	ready := false
	for time.Now().Before(deadline) {
		select {
		case <-ctx.Done():
			_ = cmd.Process.Kill()
			<-doneCh
			return ctx.Err()
		case waitErr := <-doneCh:
			detail := stderrTail.String()
			if detail != "" {
				return fmt.Errorf("llama-server exited during TTS startup (%v): %s", waitErr, detail)
			}
			return fmt.Errorf("llama-server exited during TTS startup: %v", waitErr)
		default:
		}

		hCtx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
		req, reqErr := http.NewRequestWithContext(hCtx, http.MethodGet, baseURL+"/health", nil)
		if reqErr == nil {
			resp, doErr := s.httpClient.Do(req)
			if doErr == nil {
				_, _ = io.Copy(io.Discard, resp.Body)
				resp.Body.Close()
				if resp.StatusCode == http.StatusOK {
					cancel()
					ready = true
					break
				}
			}
		}
		cancel()
		time.Sleep(100 * time.Millisecond)
	}

	if !ready {
		_ = cmd.Process.Kill()
		<-doneCh
		detail := stderrTail.String()
		if detail != "" {
			return fmt.Errorf("timed out waiting for llama-server TTS startup: %s", detail)
		}
		return errors.New("timed out waiting for llama-server TTS startup")
	}

	voices := s.fetchServerVoices(ctx, baseURL, status.Model.Source == "managed")

	s.engineMu.Lock()
	s.serverCmd = cmd
	s.serverBaseURL = baseURL
	s.serverAlive = true
	s.serverDone = doneCh
	s.loadedModelPath = targetModelPath
	s.loadedMMProjPath = targetMMProjPath
	s.loadedBackend = targetBackend
	s.loadedVoices = voices
	s.engineMu.Unlock()

	slog.Default().With("component", "tts").Info("started llama-server for TTS",
		"model", filepath.Base(targetModelPath),
		"mmproj", filepath.Base(targetMMProjPath),
		"backend", targetBackend,
		"port", port,
		"voices", len(voices),
	)
	s.llmRuntime.SetSlotLoaded(LLMSlotTTS, true)
	return nil
}

func (s *TTSService) synthesizeViaServer(
	ctx context.Context,
	baseURL string,
	isManaged bool,
	loadedVoices []string,
	text string,
	voice string,
	lang string,
) ([]byte, int, error) {
	voiceName := strings.TrimSpace(voice)
	if len(loadedVoices) > 0 {
		valid := false
		for _, v := range loadedVoices {
			if v == voiceName {
				valid = true
				break
			}
		}
		if !valid {
			voiceName = loadedVoices[0]
		}
	} else if voiceName == "" && isManaged {
		voiceName = DefaultTTSVoice
	}

	reqBody := struct {
		Input          string `json:"input"`
		Voice          string `json:"voice,omitempty"`
		Lang           string `json:"lang,omitempty"`
		ResponseFormat string `json:"response_format"`
	}{
		Input:          text,
		Voice:          voiceName,
		Lang:           strings.TrimSpace(lang),
		ResponseFormat: "wav",
	}

	rawJSON, err := json.Marshal(reqBody)
	if err != nil {
		return nil, 0, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/tts", bytes.NewReader(rawJSON))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, 0, fmt.Errorf("TTS server request failed: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, 0, fmt.Errorf("failed to read TTS audio response: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		msg := strings.TrimSpace(string(body))
		if len(msg) > 400 {
			msg = msg[:400]
		}
		return nil, 0, fmt.Errorf("TTS server returned HTTP %d: %s", resp.StatusCode, msg)
	}
	if len(body) < 44 || string(body[0:4]) != "RIFF" {
		return nil, 0, errors.New("TTS server returned invalid WAV payload")
	}
	return body, parseWAVSampleRate(body), nil
}

func (s *TTSService) ensureYzmaEngineLoadedLocked(status TTSStatusResult) error {
	targetModelPath := status.Model.ModelPath
	targetMMProjPath := status.Model.MMProjPath
	targetBackend := status.Runtime.Backend

	s.engineMu.Lock()
	alreadyMatches := s.model != 0 &&
		s.llamaCtx != 0 &&
		s.mtmdCtx != 0 &&
		s.loadedModelPath == targetModelPath &&
		s.loadedMMProjPath == targetMMProjPath &&
		s.loadedBackend == targetBackend
	s.engineMu.Unlock()

	if alreadyMatches {
		return nil
	}

	s.unloadEngineLocked()

	if err := s.llmRuntime.EnsureLibraryLoaded(true); err != nil {
		return err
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
			err = errors.New("llama.ModelLoadFromFile returned null TTS model")
		}
		return fmt.Errorf("failed to load TTS model %s: %w", filepath.Base(targetModelPath), err)
	}

	if tmpl := llama.ModelChatTemplate(model, "tts"); tmpl != "" {
		_ = llama.ModelFree(model)
		return errors.New("this TTS model requires llama-server for text-to-phoneme preprocessing; reinstall the llama.cpp runtime in Settings → Local AI")
	}

	// Audio generation reads backbone hidden states, so Embeddings must be enabled.
	cParams := llama.ContextDefaultParams()
	cParams.NCtx = 4096
	cParams.NBatch = 2048
	cParams.Embeddings = 1
	if targetBackend == "cpu" {
		cParams.Offload_kqv = 0
		cParams.OpOffload = 0
	}

	lctx, err := llama.InitFromModel(model, cParams)
	if err != nil || lctx == 0 {
		_ = llama.ModelFree(model)
		if err == nil {
			err = errors.New("llama.InitFromModel returned null TTS context")
		}
		return fmt.Errorf("failed to initialize TTS llama.cpp context: %w", err)
	}

	mtmdParams := mtmd.ContextParamsDefault()
	if targetBackend == "cpu" {
		mtmdParams.UseGPU = false
	}
	mctx, err := mtmd.InitFromFile(targetMMProjPath, model, mtmdParams)
	if err != nil || mctx == 0 {
		_ = llama.Free(lctx)
		_ = llama.ModelFree(model)
		if err == nil {
			err = errors.New("mtmd.InitFromFile returned null projector context")
		}
		return fmt.Errorf("failed to load TTS projector %s: %w", filepath.Base(targetMMProjPath), err)
	}

	if capInfo, capErr := mtmd.HelperGetCapabilities(model, mctx); capErr == nil && !capInfo.AudioGen {
		mtmd.Free(mctx)
		_ = llama.Free(lctx)
		_ = llama.ModelFree(model)
		return errors.New("loaded model/projector pair does not advertise audio generation capability in this llama.cpp build")
	}

	var voices []string
	for idx := int32(0); idx < 64; idx++ {
		name, vErr := mtmd.GenAudioVoiceName(mctx, idx)
		if vErr != nil || name == "" {
			break
		}
		voices = append(voices, name)
	}

	vocab := llama.ModelGetVocab(model)
	var bias []llama.LogitBias
	for _, tok := range llama.VocabGetSuppressTokens(vocab) {
		bias = append(bias, llama.LogitBias{Token: tok, Bias: float32(math.Inf(-1))})
	}
	sampler := llama.SamplerChainInit(llama.SamplerChainDefaultParams())
	if len(bias) > 0 {
		llama.SamplerChainAdd(sampler, llama.SamplerInitLogitBias(llama.VocabNTokens(vocab), int32(len(bias)), &bias[0]))
	}
	llama.SamplerChainAdd(sampler, llama.SamplerInitTopK(ttsDefaultTopK))
	llama.SamplerChainAdd(sampler, llama.SamplerInitTopP(ttsDefaultTopP, 1))
	llama.SamplerChainAdd(sampler, llama.SamplerInitMinP(ttsDefaultMinP, 1))
	llama.SamplerChainAdd(sampler, llama.SamplerInitTemp(ttsDefaultBackboneTemp))
	llama.SamplerChainAdd(sampler, llama.SamplerInitDist(llama.DefaultSeed))

	s.engineMu.Lock()
	s.model = model
	s.llamaCtx = lctx
	s.mtmdCtx = mctx
	s.sampler = sampler
	s.loadedModelPath = targetModelPath
	s.loadedMMProjPath = targetMMProjPath
	s.loadedBackend = targetBackend
	s.loadedVoices = voices
	s.engineMu.Unlock()

	slog.Default().With("component", "tts").Info("loaded in-process yzma TTS model",
		"model", filepath.Base(targetModelPath),
		"mmproj", filepath.Base(targetMMProjPath),
		"backend", targetBackend,
		"voices", len(voices),
	)
	s.llmRuntime.SetSlotLoaded(LLMSlotTTS, true)
	return nil
}

func (s *TTSService) synthesizeSegmentWithEngine(
	ctx context.Context,
	status TTSStatusResult,
	text string,
	voice string,
	lang string,
) ([]byte, int, error) {
	if s.synthesizeFn != nil {
		return s.synthesizeFn(ctx, text, voice, lang)
	}

	s.llmRuntime.LockInference()
	defer s.llmRuntime.UnlockInference()

	if err := ctx.Err(); err != nil {
		return nil, 0, err
	}

	// Primary path: managed llama-server from the shared ~/.theia-reader/llm/lib runtime.
	// Required for Kokoro-82M (and other templated TTS models) so llama.cpp runs the
	// model's embedded tts Jinja template, pronunciation lexicon, and G2P network.
	if serverBin := findLlamaServerBinary(s.llmRuntime.LibDir()); serverBin != "" {
		if err := s.ensureServerLoadedLocked(ctx, status, serverBin); err != nil {
			return nil, 0, err
		}
		defer s.llmRuntime.TouchSlot(LLMSlotTTS)

		s.engineMu.Lock()
		baseURL := s.serverBaseURL
		voices := append([]string(nil), s.loadedVoices...)
		s.engineMu.Unlock()

		return s.synthesizeViaServer(ctx, baseURL, status.Model.Source == "managed", voices, text, voice, lang)
	}

	// Fallback path: direct in-process yzma libmtmd helper for non-templated custom models.
	if err := s.ensureYzmaEngineLoadedLocked(status); err != nil {
		return nil, 0, err
	}
	defer s.llmRuntime.TouchSlot(LLMSlotTTS)

	if mem, err := llama.GetMemory(s.llamaCtx); err == nil {
		_ = llama.MemoryClear(mem, true)
	}
	llama.SamplerReset(s.sampler)

	var speaker mtmd.Bitmap
	voiceName := strings.TrimSpace(voice)
	if voiceName == "" && len(s.loadedVoices) > 0 {
		voiceName = s.loadedVoices[0]
	}
	if voiceName != "" {
		bmp, vErr := mtmd.GenAudioGetVoice(s.mtmdCtx, voiceName)
		if vErr == nil && bmp != 0 {
			speaker = bmp
			defer mtmd.BitmapFree(speaker)
		}
	}

	gen, err := mtmd.HelperGenAudioInit(s.llamaCtx, s.mtmdCtx)
	if err != nil {
		return nil, 0, fmt.Errorf("failed to initialize audio generator: %w", err)
	}
	defer mtmd.HelperGenAudioFree(gen)

	input, err := mtmd.HelperGenAudioInputDefault()
	if err != nil {
		return nil, 0, fmt.Errorf("llama.cpp runtime does not support audio generation: %w", err)
	}
	input.SetPrompt(text)
	if lang != "" {
		if err := input.SetLang(lang); err != nil {
			return nil, 0, err
		}
	}
	input.SpeakerRef = speaker
	// Leave input.TopK, input.TopP, and input.Temp at HelperGenAudioInputDefault()
	// (Temp = -1 lets llama.cpp use each model's own trained audio-head default).
	input.Seed = math.MaxUint32
	input.OutType = mtmd.HelperGenAudioOutTypeWAV

	if err := mtmd.HelperGenAudioSetInput(gen, &input); err != nil {
		return nil, 0, fmt.Errorf("model does not support audio generation: %w", err)
	}

	for {
		if err := ctx.Err(); err != nil {
			return nil, 0, err
		}
		remaining, stepErr := mtmd.HelperGenAudioStepPrompt(gen, 2048)
		if stepErr != nil {
			return nil, 0, fmt.Errorf("audio prompt step failed: %w", stepErr)
		}
		if remaining == 0 {
			break
		}
	}

	sampled := llama.SamplerSample(s.sampler, s.llamaCtx, -1)
	hState, err := llama.GetEmbeddingsIth(s.llamaCtx, -1, llama.ModelNEmbd(s.model))
	if err != nil {
		return nil, 0, fmt.Errorf("failed to read TTS backbone hidden state: %w", err)
	}

	maxFrames := len(text)*6 + 128
	if maxFrames < 256 {
		maxFrames = 256
	}
	if maxFrames > 1536 {
		maxFrames = 1536
	}

	for frames := 0; frames < maxFrames; frames++ {
		if frames%4 == 0 {
			if err := ctx.Err(); err != nil {
				return nil, 0, err
			}
		}
		next, stop, stepErr := mtmd.HelperGenAudioStepGen(gen, sampled, hState)
		if stepErr != nil {
			return nil, 0, fmt.Errorf("audio frame generation failed: %w", stepErr)
		}
		if stop || next == nil {
			break
		}
		hState = next
		sampled = llama.SamplerSample(s.sampler, s.llamaCtx, -1)
	}

	output, err := mtmd.HelperGenAudioGetOutput(gen)
	if err != nil {
		return nil, 0, fmt.Errorf("failed to retrieve generated WAV audio: %w", err)
	}
	if len(output.Data) == 0 {
		return nil, 0, errors.New("TTS engine produced empty audio output")
	}

	sr := int(output.SampleRate)
	if sr <= 0 {
		sr = parseWAVSampleRate(output.Data)
	}
	return output.Data, sr, nil
}

// SynthesizeTTSSegment synthesizes a single cleaned sentence/segment into a base64 WAV payload.
func (s *TTSService) SynthesizeTTSSegment(req TTSSynthesizeRequest) (TTSSynthesizeResult, error) {
	cleaned := SanitizeTTSText(req.Text)
	if cleaned == "" {
		return TTSSynthesizeResult{
			ErrorCode: "EMPTY_TEXT",
			Error:     "Text segment is empty.",
		}, nil
	}

	status := s.GetTTSStatus()
	if !status.Ready {
		if !status.Runtime.Installed {
			return TTSSynthesizeResult{
				ErrorCode: "RUNTIME_NOT_INSTALLED",
				Error:     "llama.cpp runtime is not installed. Open Settings → Local AI to download it.",
			}, nil
		}
		if !status.Runtime.SupportsAudioGen {
			return TTSSynthesizeResult{
				ErrorCode: "RUNTIME_NO_AUDIO_GEN",
				Error:     "Installed llama.cpp runtime does not include audio generation support. Reinstall or update the runtime in Settings → Local AI.",
			}, nil
		}
		return TTSSynthesizeResult{
			ErrorCode: "MODEL_NOT_READY",
			Error:     "No TTS GGUF model + mmproj pair is ready. Open Settings → Local AI to download Kokoro-82M or select custom files.",
		}, nil
	}

	voice := strings.TrimSpace(req.Voice)
	if voice == "" {
		voice = status.Config.Voice
	}
	// Leave lang empty unless explicitly specified so Kokoro infers en-us / en-gb from the voice prefix.
	lang := strings.TrimSpace(req.Lang)

	key := s.cacheKey(status.Model.ModelPath, status.Model.MMProjPath, voice, lang, cleaned)
	if hit, ok := s.getCached(key); ok {
		return TTSSynthesizeResult{
			AudioBase64: hit.audioBase64,
			SampleRate:  hit.sampleRate,
			DurationSec: hit.durationSec,
			Cached:      true,
		}, nil
	}

	jobKey := strings.TrimSpace(req.JobKey)
	if jobKey == "" {
		jobKey = "tts-default"
	}
	ctx, cleanup := s.registerJob(jobKey)
	defer cleanup()

	wavBytes, sampleRate, err := s.synthesizeSegmentWithEngine(ctx, status, cleaned, voice, lang)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return TTSSynthesizeResult{Cancelled: true}, nil
		}
		slog.Default().With("component", "tts").Error("TTS synthesis failed", "err", err)
		return TTSSynthesizeResult{
			ErrorCode: "TTS_FAILED",
			Error:     err.Error(),
		}, nil
	}

	durationSec := 0.0
	if sampleRate > 0 && len(wavBytes) > 44 {
		// Standard 16-bit mono PCM WAV has a 44-byte header and 2 bytes/sample.
		durationSec = float64(len(wavBytes)-44) / float64(sampleRate*2)
	}
	encoded := base64.StdEncoding.EncodeToString(wavBytes)
	s.putCached(ttsCacheEntry{
		key:         key,
		audioBase64: encoded,
		sampleRate:  sampleRate,
		durationSec: durationSec,
	})

	return TTSSynthesizeResult{
		AudioBase64: encoded,
		SampleRate:  sampleRate,
		DurationSec: durationSec,
		Cached:      false,
	}, nil
}
