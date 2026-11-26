package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	getter "github.com/hashicorp/go-getter"
	"github.com/hybridgroup/yzma/pkg/download"
)

const (
	// LLMDirName is the shared folder under ~/.theia-reader holding llama.cpp libraries and local GGUF models.
	LLMDirName = "llm"

	// EventLLMDownloadProgress is emitted during shared llama.cpp runtime and GGUF model downloads.
	EventLLMDownloadProgress = "llm:download-progress"
	// EventLLMModelState is emitted whenever any local LLM model slot (translation or TTS) loads or unloads.
	EventLLMModelState = "llm:model-state"
)

// PinnedLlamaVersion is the llama.cpp release pin (v1.1.0, backed by b12774) with Kokoro-82M TTS support.
var PinnedLlamaVersion = "v1.1.0"

// LLMDownloadProgress reports download progress for the shared runtime or any managed GGUF model.
type LLMDownloadProgress struct {
	Kind       string `json:"kind"` // "runtime" | "translation-model" | "tts-model"
	Active     bool   `json:"active"`
	Downloaded int64  `json:"downloaded"`
	Total      int64  `json:"total"`
	Percent    int    `json:"percent"`
	Message    string `json:"message"`
	Error      string `json:"error"`
}

// ValidateGGUFFile verifies that path points to a readable regular file starting with the 4-byte "GGUF" magic header.
func ValidateGGUFFile(path string) (int64, error) {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" {
		return 0, errors.New("model path is empty")
	}
	info, err := os.Stat(trimmed)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return 0, errors.New("model file does not exist")
		}
		return 0, fmt.Errorf("cannot access model file: %w", err)
	}
	if info.IsDir() {
		return 0, errors.New("selected path is a directory, not a .gguf file")
	}
	if info.Size() < 4 {
		return 0, errors.New("file is too small to be a valid GGUF model")
	}
	f, err := os.Open(trimmed)
	if err != nil {
		return 0, fmt.Errorf("cannot read model file: %w", err)
	}
	defer f.Close()

	var magic [4]byte
	if _, err := io.ReadFull(f, magic[:]); err != nil {
		return 0, fmt.Errorf("failed to read GGUF header: %w", err)
	}
	if string(magic[:]) != "GGUF" {
		return 0, errors.New("file is not a valid GGUF model (missing GGUF magic header)")
	}
	return info.Size(), nil
}

// detectHostBackends probes the available llama.cpp processor backends for the current host.
func detectHostBackends() []string {
	backends := []string{}
	switch runtime.GOOS {
	case "darwin":
		backends = append(backends, "metal", "cpu")
	default:
		backends = append(backends, "cpu", "vulkan")
		if hasCUDA, _ := download.HasCUDA(); hasCUDA {
			backends = append(backends, "cuda")
		}
		if hasROCm, _ := download.HasROCm(); hasROCm {
			backends = append(backends, "rocm")
		}
	}
	return backends
}

// eventProgressTracker adapts go-getter's ProgressTracker interface to Wails progress events.
type eventProgressTracker struct {
	mu       sync.Mutex
	kind     string
	emit     func(LLMDownloadProgress)
	lastEmit time.Time
}

func (t *eventProgressTracker) TrackProgress(src string, currentSize, totalSize int64, stream io.ReadCloser) io.ReadCloser {
	if stream == nil {
		return nil
	}
	return &trackedReadCloser{
		tracker: t,
		src:     filepath.Base(src),
		current: currentSize,
		total:   totalSize,
		rc:      stream,
	}
}

type trackedReadCloser struct {
	tracker *eventProgressTracker
	src     string
	current int64
	total   int64
	rc      io.ReadCloser
}

func (r *trackedReadCloser) Read(p []byte) (int, error) {
	n, err := r.rc.Read(p)
	if n > 0 {
		r.current += int64(n)
		r.report(false)
	}
	return n, err
}

func (r *trackedReadCloser) Close() error {
	r.report(true)
	return r.rc.Close()
}

func (r *trackedReadCloser) report(force bool) {
	if r.tracker == nil || r.tracker.emit == nil {
		return
	}
	r.tracker.mu.Lock()
	now := time.Now()
	if !force && now.Sub(r.tracker.lastEmit) < 150*time.Millisecond {
		r.tracker.mu.Unlock()
		return
	}
	r.tracker.lastEmit = now
	r.tracker.mu.Unlock()

	pct := 0
	if r.total > 0 {
		pct = int(float64(r.current) / float64(r.total) * 100)
		if pct > 100 {
			pct = 100
		}
	}
	r.tracker.emit(LLMDownloadProgress{
		Kind:       r.tracker.kind,
		Active:     true,
		Downloaded: r.current,
		Total:      r.total,
		Percent:    pct,
		Message:    fmt.Sprintf("Downloading %s…", r.src),
	})
}

func defaultInstallLlamaRuntime(
	ctx context.Context,
	libDir string,
	backend string,
	emit func(LLMDownloadProgress),
) error {
	arch, err := download.ParseArch(runtime.GOARCH)
	if err != nil {
		return fmt.Errorf("unsupported CPU architecture %q: %w", runtime.GOARCH, err)
	}
	osVal, err := download.ParseOS(runtime.GOOS)
	if err != nil {
		return fmt.Errorf("unsupported operating system %q: %w", runtime.GOOS, err)
	}
	proc, err := download.ParseProcessor(backend)
	if err != nil {
		return fmt.Errorf("unsupported backend %q: %w", backend, err)
	}

	if err := os.MkdirAll(libDir, 0755); err != nil {
		return fmt.Errorf("failed to create runtime directory: %w", err)
	}

	target := download.Target{
		Arch:      arch,
		OS:        osVal,
		Processor: proc,
		Version:   PinnedLlamaVersion,
	}
	if proc == download.CUDA {
		if _, cudaVer := download.HasCUDA(); cudaVer != "" {
			target.CUDAVersion = cudaVer
		}
	}

	if emit != nil {
		emit(LLMDownloadProgress{
			Kind:    "runtime",
			Active:  true,
			Percent: 0,
			Message: fmt.Sprintf("Resolving llama.cpp (%s) runtime…", backend),
		})
	}

	var tracker getter.ProgressTracker = &eventProgressTracker{
		kind: "runtime",
		emit: emit,
	}

	if err := download.Install(ctx, target, libDir, tracker, nil); err != nil {
		return fmt.Errorf("failed to install llama.cpp runtime: %w", err)
	}
	return nil
}

// ManagedModelFileSpec describes a single GGUF file to download and verify.
type ManagedModelFileSpec struct {
	URL            string
	DestPath       string
	ExpectedSHA256 string
	ExpectedBytes  int64
}

func downloadGGUFFile(
	ctx context.Context,
	httpClient *http.Client,
	spec ManagedModelFileSpec,
	kind string,
	baseDownloaded int64,
	aggregateTotal int64,
	emit func(LLMDownloadProgress),
) (int64, error) {
	if err := os.MkdirAll(filepath.Dir(spec.DestPath), 0755); err != nil {
		return 0, fmt.Errorf("failed to create models directory: %w", err)
	}

	if httpClient == nil {
		httpClient = &http.Client{Timeout: 0}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, spec.URL, nil)
	if err != nil {
		return 0, fmt.Errorf("failed to create model download request: %w", err)
	}
	req.Header.Set("User-Agent", "TheiaReader/0.1")

	fileName := filepath.Base(spec.DestPath)
	if emit != nil {
		pct := 0
		if aggregateTotal > 0 && baseDownloaded > 0 {
			pct = int(float64(baseDownloaded) / float64(aggregateTotal) * 100)
		}
		emit(LLMDownloadProgress{
			Kind:       kind,
			Active:     true,
			Downloaded: baseDownloaded,
			Total:      aggregateTotal,
			Percent:    pct,
			Message:    fmt.Sprintf("Connecting for %s…", fileName),
		})
	}

	resp, err := httpClient.Do(req)
	if err != nil {
		return 0, fmt.Errorf("failed to download %s: %w", fileName, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("Hugging Face returned HTTP %d for %s", resp.StatusCode, fileName)
	}

	fileTotal := resp.ContentLength
	if fileTotal <= 0 {
		fileTotal = spec.ExpectedBytes
	}
	effectiveTotal := aggregateTotal
	if effectiveTotal <= 0 {
		effectiveTotal = baseDownloaded + fileTotal
	}

	partPath := spec.DestPath + ".part"
	outFile, err := os.Create(partPath)
	if err != nil {
		return 0, fmt.Errorf("failed to create temporary model file: %w", err)
	}
	cleanupPart := true
	defer func() {
		if cleanupPart {
			_ = os.Remove(partPath)
		}
	}()

	hasher := sha256.New()
	buf := make([]byte, 256*1024)
	var downloaded int64
	lastEmit := time.Time{}

	for {
		if err := ctx.Err(); err != nil {
			_ = outFile.Close()
			return downloaded, err
		}
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			chunk := buf[:n]
			if _, wErr := outFile.Write(chunk); wErr != nil {
				_ = outFile.Close()
				return downloaded, fmt.Errorf("failed to write model file: %w", wErr)
			}
			_, _ = hasher.Write(chunk)
			downloaded += int64(n)

			if emit != nil && time.Since(lastEmit) >= 150*time.Millisecond {
				lastEmit = time.Now()
				cur := baseDownloaded + downloaded
				pct := 0
				if effectiveTotal > 0 {
					pct = int(float64(cur) / float64(effectiveTotal) * 100)
					if pct > 100 {
						pct = 100
					}
				}
				emit(LLMDownloadProgress{
					Kind:       kind,
					Active:     true,
					Downloaded: cur,
					Total:      effectiveTotal,
					Percent:    pct,
					Message:    fmt.Sprintf("Downloading %s…", fileName),
				})
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			_ = outFile.Close()
			return downloaded, fmt.Errorf("download interrupted: %w", readErr)
		}
	}

	if err := outFile.Sync(); err != nil {
		_ = outFile.Close()
		return downloaded, fmt.Errorf("failed to flush model file: %w", err)
	}
	if err := outFile.Close(); err != nil {
		return downloaded, fmt.Errorf("failed to close model file: %w", err)
	}

	if emit != nil {
		cur := baseDownloaded + downloaded
		pct := 0
		if effectiveTotal > 0 {
			pct = int(float64(cur) / float64(effectiveTotal) * 100)
			if pct > 100 {
				pct = 100
			}
		}
		emit(LLMDownloadProgress{
			Kind:       kind,
			Active:     true,
			Downloaded: cur,
			Total:      effectiveTotal,
			Percent:    pct,
			Message:    fmt.Sprintf("Verifying %s…", fileName),
		})
	}

	if spec.ExpectedSHA256 != "" {
		actual := hex.EncodeToString(hasher.Sum(nil))
		if !strings.EqualFold(actual, spec.ExpectedSHA256) {
			return downloaded, fmt.Errorf("%s checksum mismatch (got %s, want %s)", fileName, actual[:12], spec.ExpectedSHA256[:12])
		}
	}

	if _, err := ValidateGGUFFile(partPath); err != nil {
		return downloaded, err
	}

	_ = os.Remove(spec.DestPath)
	if err := os.Rename(partPath, spec.DestPath); err != nil {
		return downloaded, fmt.Errorf("failed to finalize model file: %w", err)
	}
	cleanupPart = false
	return downloaded, nil
}
