package logging

import (
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNormalizeAndParseLevel(t *testing.T) {
	cases := []struct {
		in   string
		norm string
		lvl  slog.Level
	}{
		{"", "info", slog.LevelInfo},
		{"INFO", "info", slog.LevelInfo},
		{"debug", "debug", slog.LevelDebug},
		{" warn ", "warn", slog.LevelWarn},
		{"warning", "warn", slog.LevelWarn},
		{"ERROR", "error", slog.LevelError},
		{"unknown", "info", slog.LevelInfo},
	}

	for _, tc := range cases {
		if got := NormalizeLevel(tc.in); got != tc.norm {
			t.Errorf("NormalizeLevel(%q) = %q, want %q", tc.in, got, tc.norm)
		}
		if got := ParseLevel(tc.in); got != tc.lvl {
			t.Errorf("ParseLevel(%q) = %v, want %v", tc.in, got, tc.lvl)
		}
	}
}

func TestManager_TextOutputAndLiveLevelSwitch(t *testing.T) {
	logsDir := filepath.Join(t.TempDir(), "logs")
	mgr, err := Setup(logsDir, "info", false)
	if err != nil {
		t.Fatalf("Setup failed: %v", err)
	}
	defer mgr.Close()

	l := mgr.Component("bookshelf")
	l.Debug("hidden debug line")
	l.Info("visible info line", "bookId", "abc123")

	mgr.SetLevel("debug")
	l.Debug("now visible debug line", "count", 3)

	if err := mgr.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}

	raw, err := os.ReadFile(mgr.LogFilePath())
	if err != nil {
		t.Fatalf("ReadFile failed: %v", err)
	}
	text := string(raw)

	if strings.Contains(text, "hidden debug line") {
		t.Errorf("debug line should not appear before level switch: %s", text)
	}
	if !strings.Contains(text, `level=INFO`) || !strings.Contains(text, `component=bookshelf`) || !strings.Contains(text, `bookId=abc123`) {
		t.Errorf("expected slog.TextHandler info fields, got: %s", text)
	}
	if !strings.Contains(text, `level=DEBUG`) || !strings.Contains(text, `now visible debug line`) {
		t.Errorf("expected debug line after live SetLevel, got: %s", text)
	}
}

func TestManager_RotatesSingleBackupCopyOnly(t *testing.T) {
	logsDir := filepath.Join(t.TempDir(), "logs")
	// Tiny threshold to force multiple rotations
	mgr, err := SetupWithMaxBytes(logsDir, "info", false, 180)
	if err != nil {
		t.Fatalf("SetupWithMaxBytes failed: %v", err)
	}

	l := mgr.Component("test")
	for i := 0; i < 12; i++ {
		l.Info("rotation test payload message", "iteration", i, "pad", "0123456789abcdef")
	}
	if err := mgr.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}

	if _, err := os.Stat(filepath.Join(logsDir, DefaultLogFileName)); err != nil {
		t.Fatalf("expected active log file to exist: %v", err)
	}
	if _, err := os.Stat(filepath.Join(logsDir, DefaultLogFileName+".1")); err != nil {
		t.Fatalf("expected single backup file .1 to exist: %v", err)
	}
	if _, err := os.Stat(filepath.Join(logsDir, DefaultLogFileName+".2")); !os.IsNotExist(err) {
		t.Fatalf("expected no .2 backup file (1 copy only), got err=%v", err)
	}

	entries, err := os.ReadDir(logsDir)
	if err != nil {
		t.Fatalf("ReadDir failed: %v", err)
	}
	if len(entries) != 2 {
		t.Fatalf("expected exactly 2 files (theia.log + theia.log.1), got %d", len(entries))
	}
}
