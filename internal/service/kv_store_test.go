package service

import (
	"bytes"
	"path/filepath"
	"testing"
)

func TestKVStore(t *testing.T) {
	store, err := NewKVStore(":memory:")
	if err != nil {
		t.Fatalf("NewKVStore(:memory:) failed: %v", err)
	}
	defer store.Close()

	// Missing key
	if _, found, err := store.Get([]byte("missing")); err != nil || found {
		t.Fatalf("expected missing key, got found=%v err=%v", found, err)
	}

	// Empty key validation
	if err := store.Set(nil, []byte("x")); err == nil {
		t.Fatalf("expected error for empty key on Set")
	}
	if _, _, err := store.Get([]byte{}); err == nil {
		t.Fatalf("expected error for empty key on Get")
	}
	if err := store.Delete([]byte{}); err == nil {
		t.Fatalf("expected error for empty key on Delete")
	}

	// Binary roundtrip & upsert
	key := []byte{0x00, 0x01, 'k', 'e', 'y'}
	val1 := []byte{0xff, 0x00, 0x42, 0x99}
	if err := store.Set(key, val1); err != nil {
		t.Fatalf("Set failed: %v", err)
	}
	got, found, err := store.Get(key)
	if err != nil || !found || !bytes.Equal(got, val1) {
		t.Fatalf("Get mismatch: got=%v found=%v err=%v", got, found, err)
	}

	val2 := []byte("updated-binary-payload")
	if err := store.Set(key, val2); err != nil {
		t.Fatalf("Set overwrite failed: %v", err)
	}
	got, found, err = store.Get(key)
	if err != nil || !found || !bytes.Equal(got, val2) {
		t.Fatalf("Get after overwrite mismatch: got=%v found=%v err=%v", got, found, err)
	}

	// Delete
	if err := store.Delete(key); err != nil {
		t.Fatalf("Delete failed: %v", err)
	}
	if _, found, err := store.Get(key); err != nil || found {
		t.Fatalf("expected key deleted, got found=%v err=%v", found, err)
	}
}

func TestKVStorePersistence(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), DefaultKVDBFileName)
	s1, err := NewKVStore(dbPath)
	if err != nil {
		t.Fatalf("open s1 failed: %v", err)
	}
	if err := s1.Set([]byte("online:selected_plugin"), []byte("royalroad")); err != nil {
		t.Fatalf("Set failed: %v", err)
	}
	if err := s1.Close(); err != nil {
		t.Fatalf("Close s1 failed: %v", err)
	}

	s2, err := NewKVStore(dbPath)
	if err != nil {
		t.Fatalf("open s2 failed: %v", err)
	}
	defer s2.Close()

	got, found, err := s2.Get([]byte("online:selected_plugin"))
	if err != nil || !found || string(got) != "royalroad" {
		t.Fatalf("persisted value mismatch: got=%q found=%v err=%v", got, found, err)
	}
}
