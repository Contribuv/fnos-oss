package store

import (
	"os"
	"path/filepath"
	"testing"
)

func TestAllowedRootsCacheRoundTrip(t *testing.T) {
	dir := t.TempDir()
	in := []string{"/vol1/photos", "/vol2/docs", "/vol1/photos", "  "}
	if err := SaveAllowedRootsCache(dir, in); err != nil {
		t.Fatalf("save: %v", err)
	}
	got := LoadAllowedRootsCache(dir)
	if len(got) != 2 || got[0] != "/vol1/photos" || got[1] != "/vol2/docs" {
		t.Fatalf("unexpected cached roots: %#v", got)
	}
}

func TestAllowedRootsCacheEmptyMeansRevoked(t *testing.T) {
	dir := t.TempDir()
	if err := SaveAllowedRootsCache(dir, nil); err != nil {
		t.Fatalf("save: %v", err)
	}
	if got := LoadAllowedRootsCache(dir); len(got) != 0 {
		t.Fatalf("expected no roots after revocation, got %#v", got)
	}
}

func TestAllowedRootsCacheIgnoresDamagedFile(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, allowedRootsCacheFile), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := LoadAllowedRootsCache(dir); got != nil {
		t.Fatalf("expected nil for damaged cache, got %#v", got)
	}
}
