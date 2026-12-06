package migration

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestNewJSONMigratorValidation(t *testing.T) {
	noop := func(map[string]any) error { return nil }

	if _, err := NewJSONMigrator("bad", nil); err == nil {
		t.Fatal("expected error for invalid target version")
	}
	if _, err := NewJSONMigrator("0.4.0", []JSONStep{{Version: "0.5.0", Name: "future", Up: noop}}); err == nil {
		t.Fatal("expected error when step exceeds target version")
	}
	if _, err := NewJSONMigrator("0.4.0", []JSONStep{
		{Version: "0.2.0", Name: "a", Up: noop},
		{Version: "0.2.0", Name: "b", Up: noop},
	}); err == nil {
		t.Fatal("expected error for duplicate step version")
	}
	if _, err := NewJSONMigrator("0.4.0", []JSONStep{{Version: "0.2.0", Name: "", Up: noop}}); err == nil {
		t.Fatal("expected error for empty step name")
	}
	if _, err := NewJSONMigrator("0.4.0", []JSONStep{{Version: "0.2.0", Name: "nil-up", Up: nil}}); err == nil {
		t.Fatal("expected error for nil Up function")
	}
}

func TestJSONMigratorRangeVersionStamping(t *testing.T) {
	// Register out of order to verify ascending SemVer sorting.
	var executed []string
	m, err := NewJSONMigrator("0.4.0", []JSONStep{
		{
			Version: "0.4.0",
			Name:    "nest-prefs",
			Up: func(doc map[string]any) error {
				executed = append(executed, "0.4.0")
				doc["nested"] = map[string]any{"renamed": doc["newName"]}
				delete(doc, "newName")
				return nil
			},
		},
		{
			Version: "0.2.0",
			Name:    "should-skip",
			Up: func(doc map[string]any) error {
				executed = append(executed, "0.2.0")
				doc["shouldNotRun"] = true
				return nil
			},
		},
		{
			Version: "0.3.0",
			Name:    "rename-key",
			Up: func(doc map[string]any) error {
				executed = append(executed, "0.3.0")
				doc["newName"] = doc["oldName"]
				delete(doc, "oldName")
				return nil
			},
		},
	})
	if err != nil {
		t.Fatalf("NewJSONMigrator failed: %v", err)
	}

	// File at 0.2.5 moving to 0.4.0 must skip 0.2.0 and apply 0.3.0 then 0.4.0.
	raw := []byte(`{"version":"0.2.5","oldName":"hello"}`)
	out, report, err := m.MigrateBytes(raw, nil)
	if err != nil {
		t.Fatalf("MigrateBytes failed: %v", err)
	}
	if !report.Migrated || report.FromVersion != "0.2.5" || report.ToVersion != "0.4.0" {
		t.Fatalf("unexpected report: %+v", report)
	}
	if len(executed) != 2 || executed[0] != "0.3.0" || executed[1] != "0.4.0" {
		t.Fatalf("expected steps [0.3.0 0.4.0], got %v", executed)
	}
	if len(report.Applied) != 2 || report.Applied[0].Version != "0.3.0" || report.Applied[1].Version != "0.4.0" {
		t.Fatalf("unexpected applied steps: %+v", report.Applied)
	}

	var doc map[string]any
	if err := json.Unmarshal(out, &doc); err != nil {
		t.Fatalf("unmarshal migrated output failed: %v", err)
	}
	if doc["version"] != "0.4.0" {
		t.Errorf("expected version 0.4.0, got %v", doc["version"])
	}
	if _, exists := doc["shouldNotRun"]; exists {
		t.Errorf("0.2.0 migration should have been skipped")
	}
	nested, ok := doc["nested"].(map[string]any)
	if !ok || nested["renamed"] != "hello" {
		t.Errorf("expected nested.renamed == hello, got %+v", doc["nested"])
	}
}

func TestJSONMigratorFutureVersionFails(t *testing.T) {
	m, err := NewJSONMigrator("0.4.0", nil)
	if err != nil {
		t.Fatalf("NewJSONMigrator failed: %v", err)
	}

	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.json")
	backupDir := filepath.Join(tmpDir, "backups")
	orig := []byte(`{"version":"0.5.0","futureFlag":true}`)
	if err := os.WriteFile(cfgPath, orig, 0644); err != nil {
		t.Fatalf("write failed: %v", err)
	}

	_, _, err = m.MigrateFile(cfgPath, backupDir, nil)
	if !errors.Is(err, ErrNewerVersion) {
		t.Fatalf("expected ErrNewerVersion, got %v", err)
	}
	if _, statErr := os.Stat(backupDir); !os.IsNotExist(statErr) {
		t.Fatalf("expected no backups dir on ErrNewerVersion")
	}
	got, _ := os.ReadFile(cfgPath)
	if string(got) != string(orig) {
		t.Fatalf("expected original file untouched")
	}
}

func TestJSONMigratorBackupsNoRetentionAndFailureSafety(t *testing.T) {
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.json")
	backupDir := filepath.Join(tmpDir, "backups")
	orig := []byte(`{"version":"0.1.0","keep":"yes"}`)
	if err := os.WriteFile(cfgPath, orig, 0644); err != nil {
		t.Fatalf("write failed: %v", err)
	}

	// 1. Mid-chain failure leaves file untouched and writes no backup.
	failing, _ := NewJSONMigrator("0.3.0", []JSONStep{
		{Version: "0.2.0", Name: "ok", Up: func(doc map[string]any) error { doc["a"] = 1; return nil }},
		{Version: "0.3.0", Name: "boom", Up: func(map[string]any) error { return errors.New("boom") }},
	})
	if _, _, err := failing.MigrateFile(cfgPath, backupDir, nil); err == nil || !strings.Contains(err.Error(), "boom") {
		t.Fatalf("expected boom error, got %v", err)
	}
	if _, statErr := os.Stat(backupDir); !os.IsNotExist(statErr) {
		t.Fatalf("expected no backup on failed migration")
	}
	if afterFail, _ := os.ReadFile(cfgPath); string(afterFail) != string(orig) {
		t.Fatalf("expected file untouched after failure")
	}

	// 2. Multiple sequential upgrades preserve ALL backups (no retention pruning).
	fixedTime := time.Date(2026, 12, 6, 4, 15, 0, 0, time.UTC)
	for i, target := range []string{"0.1.1", "0.1.2", "0.1.3", "0.1.4", "0.1.5", "0.1.6"} {
		m, err := NewJSONMigrator(target, nil)
		if err != nil {
			t.Fatalf("NewJSONMigrator(%s) failed: %v", target, err)
		}
		stepTime := fixedTime.Add(time.Duration(i) * time.Second)
		m.now = func() time.Time { return stepTime }

		_, rep, err := m.MigrateFile(cfgPath, backupDir, nil)
		if err != nil {
			t.Fatalf("MigrateFile(%s) failed: %v", target, err)
		}
		if !rep.Migrated || rep.BackupPath == "" {
			t.Fatalf("expected migrated report with backup for %s, got %+v", target, rep)
		}
	}

	entries, err := os.ReadDir(backupDir)
	if err != nil {
		t.Fatalf("ReadDir(backupDir) failed: %v", err)
	}
	if len(entries) != 6 {
		t.Fatalf("expected all 6 backups kept (no retention policy), got %d", len(entries))
	}

	// 3. Re-running at same version is a no-op with no additional backup.
	same, _ := NewJSONMigrator("0.1.6", nil)
	_, repSame, err := same.MigrateFile(cfgPath, backupDir, nil)
	if err != nil {
		t.Fatalf("MigrateFile(same) failed: %v", err)
	}
	if repSame.Migrated || repSame.BackupPath != "" {
		t.Fatalf("expected no-op on same version, got %+v", repSame)
	}
	entriesAfter, _ := os.ReadDir(backupDir)
	if len(entriesAfter) != 6 {
		t.Fatalf("expected backup count to remain 6, got %d", len(entriesAfter))
	}
}
