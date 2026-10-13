package service

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
)

var configMutex sync.Mutex

const ConfigVersion = "0.1.0"

type ConfigData struct {
	Version string `json:"version"`
	DarkMode bool  `json:"darkMode"`
}

type ConfigService struct {
	configDir string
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

func NewConfigService() (*ConfigService, error) {
	configMutex.Lock()
	defer configMutex.Unlock()
	configDir, err := getConfigDir();
	if err != nil {
		return nil, err
	}
	os.MkdirAll(configDir, os.ModePerm);
	configFile := getConfigFile(configDir)
	bytes, err := os.ReadFile(configFile)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		// File doesn't exist — create it with empty JSON.
		file, err := os.OpenFile(configFile, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
		if err == nil {
			defer file.Close()
			if _, err := file.WriteString("{}\n"); err != nil {
				return nil, err
			}
		} else if !errors.Is(err, os.ErrExist) {
			return nil, err
		}
		bytes = []byte("{\"version\":\"" + ConfigVersion + "\"}")
	}
	var configData ConfigData
	if err := json.Unmarshal(bytes, &configData); err != nil {
		return nil, err
	}
	return &ConfigService{
		configDir: configDir,
		configFile: configFile,
		configData: configData,
	}, nil
}

func (cs *ConfigService) GetConfigData() ConfigData {
	configMutex.Lock()
	defer configMutex.Unlock()
	return cs.configData
}

func (cs *ConfigService) SaveConfigData(configData ConfigData) error {
	configMutex.Lock()
	defer configMutex.Unlock()
	bytes, err := json.MarshalIndent(configData, "", "  ")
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
	if _, err := tmpFile.Write(bytes); err != nil {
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