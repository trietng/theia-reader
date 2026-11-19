package service

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

const ConfigVersion = "0.1.0"

// ReadingAppearance holds typography and visual theme settings for the EPUB reader.
type ReadingAppearance struct {
	Theme       string  `json:"theme"`
	FontFamily  string  `json:"fontFamily"`
	FontSize    int     `json:"fontSize"`
	LineHeight  float64 `json:"lineHeight"`
	IsJustified bool    `json:"isJustified"`
	LayoutFlow  string  `json:"layoutFlow"`
}

// DefaultReadingAppearance returns the default reader appearance settings.
func DefaultReadingAppearance() ReadingAppearance {
	return ReadingAppearance{
		Theme:       "parchment",
		FontFamily:  "Literata",
		FontSize:    18,
		LineHeight:  1.65,
		IsJustified: true,
		LayoutFlow:  "paginated",
	}
}

// NormalizeReadingAppearance validates and clamps ReadingAppearance fields to supported values.
func NormalizeReadingAppearance(a ReadingAppearance) ReadingAppearance {
	def := DefaultReadingAppearance()

	switch a.Theme {
	case "parchment", "crisp", "sepia", "night":
	default:
		a.Theme = def.Theme
	}

	switch a.FontFamily {
	case "Literata", "Hanken Grotesk", "Georgia", "serif":
	default:
		a.FontFamily = def.FontFamily
	}

	if a.FontSize == 0 {
		a.FontSize = def.FontSize
	} else if a.FontSize < 13 {
		a.FontSize = 13
	} else if a.FontSize > 28 {
		a.FontSize = 28
	}

	if a.LineHeight <= 0 {
		a.LineHeight = def.LineHeight
	} else if a.LineHeight < 1.0 {
		a.LineHeight = 1.0
	} else if a.LineHeight > 3.0 {
		a.LineHeight = 3.0
	}

	switch a.LayoutFlow {
	case "paginated", "scrolled":
	default:
		a.LayoutFlow = def.LayoutFlow
	}

	return a
}

// ConfigData represents persisted application configuration stored in config.json.
type ConfigData struct {
	Version               string            `json:"version"`
	DarkMode              bool              `json:"darkMode"`
	ReadingAppearance     ReadingAppearance `json:"readingAppearance"`
	BrowserExecutablePath string            `json:"browserExecutablePath"`
}

// DefaultConfigData returns the default application configuration.
func DefaultConfigData() ConfigData {
	return ConfigData{
		Version:           ConfigVersion,
		DarkMode:          false,
		ReadingAppearance: DefaultReadingAppearance(),
	}
}

// ConfigService manages reading and atomic persistence of config.json.
type ConfigService struct {
	mu         sync.Mutex
	configDir  string
	configFile string
	configData ConfigData
}

func getConfigDir() (string, error) {
	homeDir, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(homeDir, ".theia-reader"), nil
}

func getConfigFile(configDir string) string {
	return filepath.Join(configDir, "config.json")
}

// NewConfigService initializes a ConfigService backed by ~/.theia-reader/config.json.
func NewConfigService() (*ConfigService, error) {
	configDir, err := getConfigDir()
	if err != nil {
		return nil, err
	}
	return NewConfigServiceWithDir(configDir)
}

// NewConfigServiceWithDir initializes a ConfigService using a custom config directory.
func NewConfigServiceWithDir(configDir string) (*ConfigService, error) {
	if err := os.MkdirAll(configDir, 0755); err != nil {
		return nil, err
	}

	configFile := getConfigFile(configDir)
	raw, err := os.ReadFile(configFile)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		def := DefaultConfigData()
		encoded, marshalErr := json.MarshalIndent(def, "", "  ")
		if marshalErr != nil {
			return nil, marshalErr
		}
		file, openErr := os.OpenFile(configFile, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
		if openErr == nil {
			_, writeErr := file.Write(append(encoded, '\n'))
			closeErr := file.Close()
			if writeErr != nil {
				return nil, writeErr
			}
			if closeErr != nil {
				return nil, closeErr
			}
			raw = encoded
		} else if !errors.Is(openErr, os.ErrExist) {
			return nil, openErr
		} else {
			raw, err = os.ReadFile(configFile)
			if err != nil {
				return nil, err
			}
		}
	}

	var configData ConfigData
	if err := json.Unmarshal(raw, &configData); err != nil {
		return nil, err
	}
	if configData.Version == "" {
		configData.Version = ConfigVersion
	}
	configData.ReadingAppearance = NormalizeReadingAppearance(configData.ReadingAppearance)
	configData.BrowserExecutablePath = strings.TrimSpace(configData.BrowserExecutablePath)

	return &ConfigService{
		configDir:  configDir,
		configFile: configFile,
		configData: configData,
	}, nil
}

// GetConfigData returns a copy of the current configuration.
func (cs *ConfigService) GetConfigData() ConfigData {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	return cs.configData
}

// GetConfigFilePath returns the file path of config.json.
func (cs *ConfigService) GetConfigFilePath() string {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	return cs.configFile
}

func (cs *ConfigService) writeConfigLocked(configData ConfigData) error {
	if configData.Version == "" {
		configData.Version = ConfigVersion
	}
	configData.ReadingAppearance = NormalizeReadingAppearance(configData.ReadingAppearance)
	configData.BrowserExecutablePath = strings.TrimSpace(configData.BrowserExecutablePath)
	configData.BrowserExecutablePath = strings.TrimSpace(configData.BrowserExecutablePath)

	encoded, err := json.MarshalIndent(configData, "", "  ")
	if err != nil {
		return err
	}

	tmpFile, err := os.CreateTemp(cs.configDir, "config-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	defer func() {
		if tmpPath != "" {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmpFile.Write(append(encoded, '\n')); err != nil {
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
	if err := os.Rename(tmpPath, cs.configFile); err != nil {
		return err
	}
	tmpPath = ""
	cs.configData = configData
	return nil
}

// SaveConfigData persists the full ConfigData payload atomically to config.json.
func (cs *ConfigService) SaveConfigData(configData ConfigData) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	return cs.writeConfigLocked(configData)
}

// SetDarkMode updates only the DarkMode setting in config.json.
func (cs *ConfigService) SetDarkMode(darkMode bool) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	next := cs.configData
	next.DarkMode = darkMode
	return cs.writeConfigLocked(next)
}

// SetReadingAppearance updates only the ReadingAppearance defaults in config.json.
func (cs *ConfigService) SetReadingAppearance(appearance ReadingAppearance) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	next := cs.configData
	next.ReadingAppearance = NormalizeReadingAppearance(appearance)
	return cs.writeConfigLocked(next)
}

// SetBrowserExecutablePath updates only the BrowserExecutablePath setting in config.json.
func (cs *ConfigService) SetBrowserExecutablePath(path string) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	next := cs.configData
	next.BrowserExecutablePath = strings.TrimSpace(path)
	return cs.writeConfigLocked(next)
}
