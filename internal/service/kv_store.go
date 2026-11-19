package service

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	_ "modernc.org/sqlite"
)

const DefaultKVDBFileName = "kv.sqlite"

// KVStore provides a fast, CGo-free, language-agnostic binary key-value store
// backed by a SQLite WITHOUT ROWID table.
type KVStore struct {
	mu     sync.RWMutex
	db     *sql.DB
	dbPath string
}

func getDefaultKVDBPath() (string, error) {
	configDir, err := getConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(configDir, DefaultKVDBFileName), nil
}

// NewDefaultKVStore opens ~/.theia-reader/kv.sqlite.
func NewDefaultKVStore() (*KVStore, error) {
	dbPath, err := getDefaultKVDBPath()
	if err != nil {
		return nil, err
	}
	return NewKVStore(dbPath)
}

// NewKVStore opens or initializes a SQLite WITHOUT ROWID binary KV store at dbPath.
func NewKVStore(dbPath string) (*KVStore, error) {
	if dbPath != ":memory:" && !strings.HasPrefix(dbPath, "file:") {
		if err := os.MkdirAll(filepath.Dir(dbPath), 0755); err != nil {
			return nil, fmt.Errorf("failed to create kv store directory: %w", err)
		}
	}

	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, fmt.Errorf("failed to open kv sqlite database: %w", err)
	}
	db.SetMaxOpenConns(1)

	store := &KVStore{
		db:     db,
		dbPath: dbPath,
	}
	if err := store.init(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return store, nil
}

func (k *KVStore) init() error {
	pragmas := []string{
		"PRAGMA busy_timeout = 5000;",
		"PRAGMA temp_store = MEMORY;",
	}
	if k.dbPath != ":memory:" {
		pragmas = append(pragmas,
			"PRAGMA journal_mode = WAL;",
			"PRAGMA synchronous = NORMAL;",
		)
	}
	for _, pragma := range pragmas {
		if _, err := k.db.Exec(pragma); err != nil {
			return fmt.Errorf("failed executing %q: %w", pragma, err)
		}
	}

	const schema = `
	CREATE TABLE IF NOT EXISTS kv (
		key BLOB PRIMARY KEY,
		value BLOB NOT NULL
	) WITHOUT ROWID;`
	if _, err := k.db.Exec(schema); err != nil {
		return fmt.Errorf("failed creating kv table: %w", err)
	}
	return nil
}

// Close closes the underlying SQLite connection.
func (k *KVStore) Close() error {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.db == nil {
		return nil
	}
	return k.db.Close()
}

// Get retrieves the raw binary value for key. Returns (nil, false, nil) if not found.
func (k *KVStore) Get(key []byte) ([]byte, bool, error) {
	if len(key) == 0 {
		return nil, false, errors.New("kv key cannot be empty")
	}
	k.mu.RLock()
	defer k.mu.RUnlock()

	var value []byte
	err := k.db.QueryRow("SELECT value FROM kv WHERE key = ?", key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, fmt.Errorf("kv get failed: %w", err)
	}
	out := make([]byte, len(value))
	copy(out, value)
	return out, true, nil
}

// Set inserts or replaces the binary value for key.
func (k *KVStore) Set(key []byte, value []byte) error {
	if len(key) == 0 {
		return errors.New("kv key cannot be empty")
	}
	if value == nil {
		value = []byte{}
	}
	k.mu.Lock()
	defer k.mu.Unlock()

	_, err := k.db.Exec(`
		INSERT INTO kv (key, value) VALUES (?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value
	`, key, value)
	if err != nil {
		return fmt.Errorf("kv set failed: %w", err)
	}
	return nil
}

// Delete removes key from the store (no-op if absent).
func (k *KVStore) Delete(key []byte) error {
	if len(key) == 0 {
		return errors.New("kv key cannot be empty")
	}
	k.mu.Lock()
	defer k.mu.Unlock()

	if _, err := k.db.Exec("DELETE FROM kv WHERE key = ?", key); err != nil {
		return fmt.Errorf("kv delete failed: %w", err)
	}
	return nil
}
