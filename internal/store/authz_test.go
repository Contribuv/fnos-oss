package store

import (
	"os"
	"path/filepath"
	"testing"
)

func TestFilterVolumeRoots(t *testing.T) {
	got := FilterVolumeRoots([]string{
		"/vol1/share",
		"/vol02/team/data",
		"/vol1/share/../other",
		"/volume-fake/data",
		"/tmp",
		"relative/path",
		"",
		"/vol1/share\x00evil",
	})
	want := []string{"/vol1/share", "/vol02/team/data", "/vol1/other"}
	if len(got) != len(want) {
		t.Fatalf("roots = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("roots[%d] = %q, want %q (all: %v)", i, got[i], want[i], got)
		}
	}
}

func TestAccessibleRootsFromEnv(t *testing.T) {
	t.Setenv("TRIM_DATA_ACCESSIBLE_PATHS", "/vol1/share:/tmp:/vol2/team")
	got := AccessibleRootsFromEnv()
	want := []string{"/vol1/share", "/vol2/team"}
	if len(got) != len(want) {
		t.Fatalf("roots = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("roots[%d] = %q, want %q", i, got[i], want[i])
		}
	}
}

func TestSetAllowedRootsResolvesSymlinksAndDedupes(t *testing.T) {
	s := newTestStore(t)
	dir := t.TempDir()
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(dir, link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	s.SetAllowedRoots([]string{dir, link, filepath.Join(dir, "missing")})

	roots := s.AllowedRoots()
	real, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(roots) != 1 || roots[0] != real {
		t.Fatalf("roots = %v, want [%s]", roots, real)
	}
}
