package logging

import (
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

const (
	// DefaultLogFileName is the active log file name inside the logs directory.
	DefaultLogFileName = "theia.log"
	// DefaultMaxLogBytes is the maximum size of theia.log before rotating to theia.log.1 (5 MB).
	DefaultMaxLogBytes int64 = 5 << 20
)

// NormalizeLevel returns a canonical lowercase log level ("debug", "info", "warn", "error"),
// defaulting to "info" for empty or unrecognized values.
func NormalizeLevel(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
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

// ParseLevel converts a string level name into a slog.Level, defaulting to slog.LevelInfo.
func ParseLevel(raw string) slog.Level {
	switch NormalizeLevel(raw) {
	case "debug":
		return slog.LevelDebug
	case "warn":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

// rotatingFileWriter appends to a single log file and rotates it to <path>.1
// (keeping 1 backup copy only) once maxBytes would be exceeded.
type rotatingFileWriter struct {
	mu       sync.Mutex
	path     string
	maxBytes int64
	file     *os.File
	size     int64
}

func newRotatingFileWriter(path string, maxBytes int64) (*rotatingFileWriter, error) {
	if maxBytes <= 0 {
		maxBytes = DefaultMaxLogBytes
	}
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return nil, fmt.Errorf("create log directory: %w", err)
	}
	w := &rotatingFileWriter{
		path:     path,
		maxBytes: maxBytes,
	}
	if err := w.openLocked(); err != nil {
		return nil, err
	}
	return w, nil
}

func (w *rotatingFileWriter) openLocked() error {
	f, err := os.OpenFile(w.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
	if err != nil {
		return fmt.Errorf("open log file %q: %w", w.path, err)
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return fmt.Errorf("stat log file %q: %w", w.path, err)
	}
	w.file = f
	w.size = info.Size()
	return nil
}

func (w *rotatingFileWriter) rotateLocked() error {
	if w.file != nil {
		_ = w.file.Close()
		w.file = nil
	}
	backupPath := w.path + ".1"
	// On Windows, os.Rename fails if destination exists; remove existing backup first.
	_ = os.Remove(backupPath)
	if err := os.Rename(w.path, backupPath); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("rotate log file to %q: %w", backupPath, err)
	}
	return w.openLocked()
}

func (w *rotatingFileWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()

	if w.file == nil {
		if err := w.openLocked(); err != nil {
			return 0, err
		}
	}

	if w.size > 0 && w.size+int64(len(p)) > w.maxBytes {
		if err := w.rotateLocked(); err != nil {
			return 0, err
		}
	}

	n, err := w.file.Write(p)
	w.size += int64(n)
	return n, err
}

func (w *rotatingFileWriter) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return nil
	}
	err := w.file.Close()
	w.file = nil
	return err
}

// Manager owns the application's slog.Logger, dynamic LevelVar, and underlying rotating file sink.
type Manager struct {
	logsDir     string
	logFilePath string
	levelVar    *slog.LevelVar
	logger      *slog.Logger
	fileWriter  *rotatingFileWriter
}

// Setup initializes structured slog.TextHandler logging inside logsDir (creating it if needed).
func Setup(logsDir string, level string, mirrorStderr bool) (*Manager, error) {
	return SetupWithMaxBytes(logsDir, level, mirrorStderr, DefaultMaxLogBytes)
}

// SetupWithMaxBytes initializes logging with an explicit rotation threshold (useful for tests).
func SetupWithMaxBytes(logsDir string, level string, mirrorStderr bool, maxBytes int64) (*Manager, error) {
	logFilePath := filepath.Join(logsDir, DefaultLogFileName)
	fw, err := newRotatingFileWriter(logFilePath, maxBytes)
	if err != nil {
		return nil, err
	}

	levelVar := &slog.LevelVar{}
	levelVar.Set(ParseLevel(level))

	var sink io.Writer = fw
	if mirrorStderr {
		sink = io.MultiWriter(fw, os.Stderr)
	}

	handler := slog.NewTextHandler(sink, &slog.HandlerOptions{
		Level: levelVar,
	})
	logger := slog.New(handler)

	return &Manager{
		logsDir:     logsDir,
		logFilePath: logFilePath,
		levelVar:    levelVar,
		logger:      logger,
		fileWriter:  fw,
	}, nil
}

// Logger returns the root *slog.Logger.
func (m *Manager) Logger() *slog.Logger {
	return m.logger
}

// Component returns a child logger tagged with component=<name>.
func (m *Manager) Component(name string) *slog.Logger {
	return m.logger.With("component", name)
}

// Level returns the current active slog.Level.
func (m *Manager) Level() slog.Level {
	return m.levelVar.Level()
}

// SetLevel updates the active log level immediately at runtime.
func (m *Manager) SetLevel(raw string) slog.Level {
	lvl := ParseLevel(raw)
	m.levelVar.Set(lvl)
	return lvl
}

// LogsDir returns the directory holding log files.
func (m *Manager) LogsDir() string {
	return m.logsDir
}

// LogFilePath returns the path to the active theia.log file.
func (m *Manager) LogFilePath() string {
	return m.logFilePath
}

// Close flushes and closes the underlying log file handle.
func (m *Manager) Close() error {
	if m.fileWriter == nil {
		return nil
	}
	return m.fileWriter.Close()
}
