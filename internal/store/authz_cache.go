package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// allowedRootsCacheFile keeps the last folder authorisation reported by fnOS.
// Upgrades can leave the app without a fresh api-scope until the administrator
// saves the folder permissions again; without this fallback every file-bound
// bucket would suddenly look empty right after an upgrade.
const allowedRootsCacheFile = "allowed-roots.json"

type allowedRootsCache struct {
	SavedAt time.Time `json:"saved_at"`
	Paths   []string  `json:"paths"`
}

// LoadAllowedRootsCache returns the folders saved by the last successful
// authorisation lookup. A missing or damaged file yields no paths.
func LoadAllowedRootsCache(dataDir string) []string {
	if strings.TrimSpace(dataDir) == "" {
		return nil
	}
	raw, err := os.ReadFile(filepath.Join(dataDir, allowedRootsCacheFile))
	if err != nil {
		return nil
	}
	var c allowedRootsCache
	if err := json.Unmarshal(raw, &c); err != nil {
		return nil
	}
	out := make([]string, 0, len(c.Paths))
	for _, p := range c.Paths {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// SaveAllowedRootsCache records the latest authorisation so the next start can
// fall back to it when the fnOS API is temporarily unavailable. An empty list is
// stored too: it means the administrator revoked every folder.
func SaveAllowedRootsCache(dataDir string, paths []string) error {
	if strings.TrimSpace(dataDir) == "" {
		return nil
	}
	clean := make([]string, 0, len(paths))
	seen := make(map[string]bool, len(paths))
	for _, p := range paths {
		if p = strings.TrimSpace(p); p == "" || seen[p] {
			continue
		}
		seen[p] = true
		clean = append(clean, p)
	}
	raw, err := json.MarshalIndent(allowedRootsCache{SavedAt: time.Now(), Paths: clean}, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(dataDir, allowedRootsCacheFile+".tmp")
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(dataDir, allowedRootsCacheFile))
}
