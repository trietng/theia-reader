package migration

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

var (
	// ErrNewerVersion is returned when an on-disk file has a version newer than the running app supports.
	ErrNewerVersion = errors.New("file version is newer than supported application version")
	// ErrInvalidJSONObject is returned when a JSON file does not contain a top-level JSON object.
	ErrInvalidJSONObject = errors.New("expected top-level JSON object")
)

// JSONStep defines a single version-stamped migration operating on a raw JSON object document.
type JSONStep struct {
	Version     string
	Name        string
	Description string
	Up          func(doc map[string]any) error
}

// AppliedStep records a single migration step that was executed.
type AppliedStep struct {
	Version string `json:"version"`
	Name    string `json:"name"`
}

// Report describes the outcome of running a migrator on a JSON document or file.
type Report struct {
	FromVersion string        `json:"fromVersion"`
	ToVersion   string        `json:"toVersion"`
	Applied     []AppliedStep `json:"applied"`
	BackupPath  string        `json:"backupPath"`
	Migrated    bool          `json:"migrated"`
}

type parsedJSONStep struct {
	ver  SemVer
	step JSONStep
}

// JSONMigrator validates and runs version-stamped migrations against a JSON object document.
type JSONMigrator struct {
	target SemVer
	steps  []parsedJSONStep
	now    func() time.Time
}

// NewJSONMigrator constructs a validated JSONMigrator targeting targetVersion (strict MAJOR.MINOR.PATCH).
// Every step must have a unique valid version <= targetVersion, a non-empty Name, and a non-nil Up handler.
func NewJSONMigrator(targetVersion string, steps []JSONStep) (*JSONMigrator, error) {
	target, err := ParseSemVer(targetVersion)
	if err != nil {
		return nil, fmt.Errorf("invalid target version: %w", err)
	}

	seen := make(map[SemVer]string, len(steps))
	parsed := make([]parsedJSONStep, 0, len(steps))
	for _, s := range steps {
		ver, parseErr := ParseSemVer(s.Version)
		if parseErr != nil {
			return nil, fmt.Errorf("invalid step version %q (%s): %w", s.Version, s.Name, parseErr)
		}
		if strings.TrimSpace(s.Name) == "" {
			return nil, fmt.Errorf("migration step v%s has empty name", ver.String())
		}
		if s.Up == nil {
			return nil, fmt.Errorf("migration step v%s (%s) has nil Up function", ver.String(), s.Name)
		}
		if ver.Compare(target) > 0 {
			return nil, fmt.Errorf("migration step v%s (%s) exceeds target version v%s", ver.String(), s.Name, target.String())
		}
		if prevName, dup := seen[ver]; dup {
			return nil, fmt.Errorf("duplicate migration step for version v%s (%s and %s)", ver.String(), prevName, s.Name)
		}
		seen[ver] = s.Name
		parsed = append(parsed, parsedJSONStep{ver: ver, step: s})
	}

	sort.Slice(parsed, func(i, j int) bool {
		return parsed[i].ver.Compare(parsed[j].ver) < 0
	})

	return &JSONMigrator{
		target: target,
		steps:  parsed,
		now:    time.Now,
	}, nil
}

// TargetVersion returns the target MAJOR.MINOR.PATCH version string.
func (m *JSONMigrator) TargetVersion() string {
	return m.target.String()
}

func readDocumentVersion(doc map[string]any) (SemVer, error) {
	rawVal, exists := doc["version"]
	if !exists || rawVal == nil {
		return SemVer{0, 0, 0}, nil
	}
	strVal, ok := rawVal.(string)
	if !ok {
		return SemVer{}, fmt.Errorf("%w: version field must be a string", ErrInvalidVersion)
	}
	if strings.TrimSpace(strVal) == "" {
		return SemVer{0, 0, 0}, nil
	}
	return ParseSemVer(strVal)
}

// MigrateBytes parses raw JSON bytes, checks the document version against the target version,
// applies all steps strictly greater than the file version and <= target version in ascending order,
// stamps "version" to the target version, and runs the optional validate callback before returning.
func (m *JSONMigrator) MigrateBytes(raw []byte, validate func(migrated []byte) ([]byte, error)) ([]byte, Report, error) {
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, Report{}, fmt.Errorf("failed to parse JSON document: %w", err)
	}
	if doc == nil {
		return nil, Report{}, ErrInvalidJSONObject
	}

	fileVer, err := readDocumentVersion(doc)
	if err != nil {
		return nil, Report{}, err
	}

	report := Report{
		FromVersion: fileVer.String(),
		ToVersion:   m.target.String(),
		Applied:     []AppliedStep{},
	}

	cmp := fileVer.Compare(m.target)
	if cmp > 0 {
		return nil, report, fmt.Errorf("%w: file is v%s, app supports up to v%s", ErrNewerVersion, fileVer.String(), m.target.String())
	}
	if cmp == 0 {
		return raw, report, nil
	}

	for _, entry := range m.steps {
		if entry.ver.Compare(fileVer) <= 0 {
			continue
		}
		if entry.ver.Compare(m.target) > 0 {
			break
		}
		if err := entry.step.Up(doc); err != nil {
			return nil, report, fmt.Errorf("migration v%s (%s) failed: %w", entry.ver.String(), entry.step.Name, err)
		}
		report.Applied = append(report.Applied, AppliedStep{
			Version: entry.ver.String(),
			Name:    entry.step.Name,
		})
	}

	doc["version"] = m.target.String()

	encoded, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return nil, report, fmt.Errorf("failed to serialize migrated JSON: %w", err)
	}
	encoded = append(encoded, '\n')

	if validate != nil {
		validated, valErr := validate(encoded)
		if valErr != nil {
			return nil, report, fmt.Errorf("post-migration validation failed: %w", valErr)
		}
		if len(validated) > 0 {
			encoded = validated
		}
	}

	report.Migrated = true
	return encoded, report, nil
}

// MigrateFile reads filePath, runs any pending migrations in memory with optional post-migration
// validation, writes a permanent backup of the original bytes into backupDir, and atomically
// replaces filePath. If no migration is needed or any error occurs, filePath is left untouched.
func (m *JSONMigrator) MigrateFile(filePath string, backupDir string, validate func(migrated []byte) ([]byte, error)) ([]byte, Report, error) {
	raw, err := os.ReadFile(filePath)
	if err != nil {
		return nil, Report{}, err
	}

	migratedBytes, report, err := m.MigrateBytes(raw, validate)
	if err != nil || !report.Migrated {
		return migratedBytes, report, err
	}

	backupPath, err := m.writeBackupFile(filePath, backupDir, report.FromVersion, raw)
	if err != nil {
		return nil, report, fmt.Errorf("failed to create pre-migration backup: %w", err)
	}
	report.BackupPath = backupPath

	if err := writeFileAtomic(filePath, migratedBytes); err != nil {
		return nil, report, fmt.Errorf("failed to persist migrated file: %w", err)
	}

	return migratedBytes, report, nil
}

func (m *JSONMigrator) writeBackupFile(srcPath string, backupDir string, fromVersion string, raw []byte) (string, error) {
	if err := os.MkdirAll(backupDir, 0755); err != nil {
		return "", err
	}

	base := filepath.Base(srcPath)
	ext := filepath.Ext(base)
	stem := strings.TrimSuffix(base, ext)
	if stem == "" {
		stem = "config"
	}
	if ext == "" {
		ext = ".json"
	}

	ts := m.now().UTC().Format("20060102T150405.000Z")
	for attempt := 0; attempt < 1000; attempt++ {
		name := fmt.Sprintf("%s.v%s-%s.bak%s", stem, fromVersion, ts, ext)
		if attempt > 0 {
			name = fmt.Sprintf("%s.v%s-%s-%d.bak%s", stem, fromVersion, ts, attempt, ext)
		}
		dst := filepath.Join(backupDir, name)
		f, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
		if err != nil {
			if errors.Is(err, os.ErrExist) {
				continue
			}
			return "", err
		}
		_, writeErr := f.Write(raw)
		syncErr := f.Sync()
		closeErr := f.Close()
		if writeErr != nil {
			_ = os.Remove(dst)
			return "", writeErr
		}
		if syncErr != nil {
			_ = os.Remove(dst)
			return "", syncErr
		}
		if closeErr != nil {
			_ = os.Remove(dst)
			return "", closeErr
		}
		return dst, nil
	}
	return "", fmt.Errorf("failed to allocate unique backup filename in %s", backupDir)
}

func writeFileAtomic(dstPath string, data []byte) error {
	dir := filepath.Dir(dstPath)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}

	tmpFile, err := os.CreateTemp(dir, filepath.Base(dstPath)+"-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	defer func() {
		if tmpPath != "" {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmpFile.Write(data); err != nil {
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
	if err := os.Rename(tmpPath, dstPath); err != nil {
		return err
	}
	tmpPath = ""
	return nil
}
