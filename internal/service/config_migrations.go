package service

import (
	"encoding/json"
	"path/filepath"
	"theia/internal/migration"
)

const configBackupsDirName = "backups"

func configMigrationSteps() []migration.JSONStep {
	return []migration.JSONStep{
		{
			Version:     "0.1.0",
			Name:        "init-v0.1.0",
			Description: "Normalize pre-versioned config.json fields to the 0.1.0 baseline",
			Up: func(doc map[string]any) error {
				if rawLevel, ok := doc["logLevel"].(string); ok {
					doc["logLevel"] = NormalizeLogLevel(rawLevel)
				}
				if rawEngine, ok := doc["webSearchEngine"].(string); ok {
					doc["webSearchEngine"] = NormalizeWebSearchEngine(rawEngine)
				}
				return nil
			},
		},
		{
			Version:     "0.1.1",
			Name:        "add-chapter-prefetch-count",
			Description: "Initialize chapterPrefetchCount default (1) for online novel chapter pre-fetching",
			Up: func(doc map[string]any) error {
				raw, exists := doc["chapterPrefetchCount"]
				if !exists || raw == nil {
					doc["chapterPrefetchCount"] = DefaultChapterPrefetchCount
					return nil
				}
				if num, ok := raw.(float64); ok {
					doc["chapterPrefetchCount"] = NormalizeChapterPrefetchCount(int(num))
				}
				return nil
			},
		},
	}
}

func newConfigMigrator() (*migration.JSONMigrator, error) {
	return migration.NewJSONMigrator(ConfigVersion, configMigrationSteps())
}

func configBackupDir(configDir string) string {
	return filepath.Join(configDir, configBackupsDirName)
}

func validateAndCanonicalizeConfigBytes(raw []byte) ([]byte, error) {
	cfg := DefaultConfigData()
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, err
	}
	cfg = normalizeConfigData(cfg)
	cfg.Version = ConfigVersion
	encoded, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(encoded, '\n'), nil
}
