package service

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"sync"
	"sync/atomic"
	"testing"
)

func newTestTTSEnv(t *testing.T) (*LLMRuntimeService, *TTSService, *ConfigService) {
	t.Helper()
	root := t.TempDir()
	cfgSvc, err := NewConfigServiceWithDir(filepath.Join(root, "config"))
	if err != nil {
		t.Fatalf("NewConfigServiceWithDir failed: %v", err)
	}
	llmSvc, err := NewLLMRuntimeServiceWithDir(filepath.Join(root, "llm"), cfgSvc)
	if err != nil {
		t.Fatalf("NewLLMRuntimeServiceWithDir failed: %v", err)
	}
	llmSvc.detectBackendsFn = func() []string { return []string{"cpu", "vulkan"} }
	t.Cleanup(func() { llmSvc.Close() })

	ttsSvc, err := NewTTSServiceWithDeps(llmSvc, cfgSvc)
	if err != nil {
		t.Fatalf("NewTTSServiceWithDeps failed: %v", err)
	}
	t.Cleanup(func() { ttsSvc.Close() })

	return llmSvc, ttsSvc, cfgSvc
}

func TestSanitizeTTSText(t *testing.T) {
	in := "  \u201cHello,\u201d she said \u2014 smiling 😊!\n\tIt\u2019s   2026\u2026  "
	got := SanitizeTTSText(in)
	want := `"Hello," she said , smiling ! It's 2026...`
	if got != want {
		t.Fatalf("SanitizeTTSText() = %q, want %q", got, want)
	}
}

func TestTTSReadinessCustomPrecedenceAndDelete(t *testing.T) {
	llmSvc, ttsSvc, cfgSvc := newTestTTSEnv(t)

	initial := ttsSvc.GetTTSStatus()
	if initial.Ready || initial.Runtime.Installed || initial.Model.Ready {
		t.Fatalf("expected unready initial TTS status, got %+v", initial)
	}
	if !initial.EnglishOnly {
		t.Fatalf("expected EnglishOnly=true by default")
	}

	// Install stub shared runtime
	llmSvc.installRuntimeFn = func(ctx context.Context, libDir string, backend string) error {
		writeFakeLlamaLib(t, libDir)
		return nil
	}
	if _, err := llmSvc.InstallRuntime("vulkan"); err != nil {
		t.Fatalf("InstallRuntime failed: %v", err)
	}

	// Download managed Kokoro-82M pair via offline hook
	ttsSvc.downloadModelFn = func(ctx context.Context, modelDest string, mmprojDest string) error {
		writeFakeGGUF(t, modelDest)
		writeFakeGGUF(t, mmprojDest)
		return nil
	}
	mdl, err := ttsSvc.DownloadTTSModel()
	if err != nil {
		t.Fatalf("DownloadTTSModel failed: %v", err)
	}
	if !mdl.Ready || !mdl.ManagedInstalled || mdl.Source != "managed" {
		t.Fatalf("expected managed TTS model ready, got %+v", mdl)
	}

	status := ttsSvc.GetTTSStatus()
	if !status.Ready || !status.EnglishOnly {
		t.Fatalf("expected TTS Ready=true and EnglishOnly=true, got %+v", status)
	}

	// Custom override requires BOTH model + mmproj
	customModel := filepath.Join(t.TempDir(), "custom-tts.gguf")
	customMMProj := filepath.Join(t.TempDir(), "custom-mmproj.gguf")
	writeFakeGGUF(t, customModel)
	_ = cfgSvc.SetTTSConfig(TTSConfig{CustomModelPath: customModel, Speed: 1.0, AutoAdvance: true})
	missingProj := ttsSvc.GetTTSStatus()
	if missingProj.Ready || missingProj.Model.CustomMMProjValid {
		t.Fatalf("expected unready status when custom mmproj is missing, got %+v", missingProj.Model)
	}

	writeFakeGGUF(t, customMMProj)
	_ = cfgSvc.SetTTSConfig(TTSConfig{
		CustomModelPath:  customModel,
		CustomMMProjPath: customMMProj,
		Speed:            1.0,
		AutoAdvance:      true,
	})
	customStatus := ttsSvc.GetTTSStatus()
	if !customStatus.Ready || customStatus.Model.Source != "custom" || customStatus.EnglishOnly {
		t.Fatalf("expected custom TTS ready with EnglishOnly=false, got %+v", customStatus)
	}

	// Clear custom and delete managed pair
	_ = cfgSvc.SetTTSConfig(DefaultTTSConfig())
	afterDel, err := ttsSvc.DeleteManagedTTSModel()
	if err != nil {
		t.Fatalf("DeleteManagedTTSModel failed: %v", err)
	}
	if afterDel.Ready || afterDel.ManagedInstalled {
		t.Fatalf("expected managed TTS pair deleted, got %+v", afterDel)
	}
}

func TestTTSSynthesizeCacheAndCancel(t *testing.T) {
	llmSvc, ttsSvc, _ := newTestTTSEnv(t)

	llmSvc.installRuntimeFn = func(ctx context.Context, libDir string, backend string) error {
		writeFakeLlamaLib(t, libDir)
		return nil
	}
	_, _ = llmSvc.InstallRuntime("cpu")

	ttsSvc.downloadModelFn = func(ctx context.Context, modelDest string, mmprojDest string) error {
		writeFakeGGUF(t, modelDest)
		writeFakeGGUF(t, mmprojDest)
		return nil
	}
	_, _ = ttsSvc.DownloadTTSModel()

	// Build a minimal 44-byte WAV header + 24000 bytes (0.5s at 24 kHz 16-bit mono)
	fakeWAV := make([]byte, 44+24000)
	copy(fakeWAV[:4], "RIFF")
	var calls atomic.Int32
	ttsSvc.synthesizeFn = func(ctx context.Context, text string, voice string, lang string) ([]byte, int, error) {
		calls.Add(1)
		return fakeWAV, 24000, nil
	}

	res1, err := ttsSvc.SynthesizeTTSSegment(TTSSynthesizeRequest{
		JobKey: "reader-1",
		Text:   "Hello from Kokoro.",
	})
	if err != nil || res1.Error != "" {
		t.Fatalf("first SynthesizeTTSSegment failed: err=%v res=%+v", err, res1)
	}
	if res1.Cached || res1.SampleRate != 24000 || res1.DurationSec < 0.49 || res1.DurationSec > 0.51 {
		t.Fatalf("unexpected res1: %+v", res1)
	}
	if _, decErr := base64.StdEncoding.DecodeString(res1.AudioBase64); decErr != nil {
		t.Fatalf("invalid base64 audio: %v", decErr)
	}

	// Second identical request should hit in-memory LRU cache
	res2, err := ttsSvc.SynthesizeTTSSegment(TTSSynthesizeRequest{
		JobKey: "reader-1",
		Text:   "Hello from Kokoro.",
	})
	if err != nil || !res2.Cached || calls.Load() != 1 {
		t.Fatalf("expected cached hit with calls=1, got cached=%v calls=%d err=%v", res2.Cached, calls.Load(), err)
	}

	// Verify shared slot model-state event emission
	var mu sync.Mutex
	var events []LLMModelStateEvent
	AttachLLMEventEmitter(llmSvc, func(name string, data any) {
		if name == EventLLMModelState {
			if ev, ok := data.(LLMModelStateEvent); ok {
				mu.Lock()
				events = append(events, ev)
				mu.Unlock()
			}
		}
	})
	llmSvc.SetSlotLoaded(LLMSlotTTS, true)
	llmSvc.SetSlotLoaded(LLMSlotTranslation, true)
	status := llmSvc.GetLLMStatus()
	if !status.ModelLoaded || !status.TTSLoaded || !status.TranslationLoaded {
		t.Fatalf("expected both slots loaded, got %+v", status)
	}
	llmSvc.SetSlotLoaded(LLMSlotTTS, false)
	llmSvc.SetSlotLoaded(LLMSlotTranslation, false)

	mu.Lock()
	defer mu.Unlock()
	if len(events) != 4 || !events[0].TTSLoaded || !events[1].TranslationLoaded || events[3].Loaded {
		t.Fatalf("unexpected llm:model-state sequence: %+v", events)
	}
}

func TestKokoroVoiceFilteringAndServerSynthesis(t *testing.T) {
	got := filterKokoroEnglishVoices([]string{"zf_xiaobei", "bm_george", "af_bella", "ef_dora", "af_heart", "am_adam", "bf_emma", "jf_alpha"})
	want := []string{"af_heart", "af_bella", "am_adam", "bf_emma", "bm_george"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("filterKokoroEnglishVoices() = %v, want %v", got, want)
	}

	// Build a valid 44-byte RIFF/WAVE header with 24000 Hz sample rate
	wav := make([]byte, 44+4800)
	copy(wav[0:4], "RIFF")
	copy(wav[8:12], "WAVE")
	binary.LittleEndian.PutUint32(wav[24:28], 24000)

	var seenVoice string
	var seenInput string
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/props":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"voices": []string{"ef_dora", "bf_emma", "af_heart", "am_michael"},
			})
		case "/tts":
			var body struct {
				Input string `json:"input"`
				Voice string `json:"voice"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenInput = body.Input
			seenVoice = body.Voice
			w.Header().Set("Content-Type", "audio/wav")
			_, _ = w.Write(wav)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})

	_, ttsSvc, _ := newTestTTSEnv(t)
	ttsSvc.httpClient = &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			return rec.Result(), nil
		}),
	}

	voices := ttsSvc.fetchServerVoices(context.Background(), "http://tts.local", true)
	wantVoices := []string{"af_heart", "am_michael", "bf_emma"}
	if !reflect.DeepEqual(voices, wantVoices) {
		t.Fatalf("fetchServerVoices() = %v, want %v", voices, wantVoices)
	}

	outWAV, sr, err := ttsSvc.synthesizeViaServer(context.Background(), "http://tts.local", true, voices, "Hello world.", "", "")
	if err != nil {
		t.Fatalf("synthesizeViaServer failed: %v", err)
	}
	if sr != 24000 || len(outWAV) != len(wav) || seenVoice != "af_heart" || seenInput != "Hello world." {
		t.Fatalf("unexpected server synth result: sr=%d len=%d voice=%q input=%q", sr, len(outWAV), seenVoice, seenInput)
	}

	if runtimeVersionSupportsKokoro("v1.0.0") || runtimeVersionSupportsKokoro("b12219") {
		t.Fatal("expected pre-Kokoro versions to be flagged as unsupported")
	}
	if !runtimeVersionSupportsKokoro("v1.1.0") || !runtimeVersionSupportsKokoro("b12774") {
		t.Fatal("expected v1.1.0 / b12774 to support Kokoro")
	}
}
