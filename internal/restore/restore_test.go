package restore

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"fnososs/internal/store"
)

func newStore(t *testing.T) (string, *store.Store) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	return dir, st
}

func snapshot(t *testing.T, st *store.Store) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := st.WriteSnapshot(&buf); err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	return buf.Bytes()
}

func bucketNames(t *testing.T, dir string) []string {
	t.Helper()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer st.Close()
	buckets, err := st.ListBuckets()
	if err != nil {
		t.Fatalf("list buckets: %v", err)
	}
	names := make([]string, 0, len(buckets))
	for _, b := range buckets {
		names = append(names, b.Name)
	}
	return names
}

func TestStageAndApplyMeta(t *testing.T) {
	dir, st := newStore(t)
	if _, err := st.CreateBucket("before"); err != nil {
		t.Fatal(err)
	}
	snap := snapshot(t, st)
	if _, err := st.CreateBucket("after"); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	p, err := StageMeta(dir, "meta.db", bytes.NewReader(snap))
	if err != nil {
		t.Fatalf("stage meta: %v", err)
	}
	if p.Scope != MetaScope {
		t.Fatalf("scope = %q", p.Scope)
	}
	applied, err := Apply(dir)
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	if !applied {
		t.Fatal("apply reported no work")
	}

	names := bucketNames(t, dir)
	if len(names) != 1 || names[0] != "before" {
		t.Fatalf("buckets after restore = %v", names)
	}

	// The previous database must be kept for manual rollback.
	backups, err := filepath.Glob(filepath.Join(dir, DirName, "backup-*", "meta.db"))
	if err != nil || len(backups) != 1 {
		t.Fatalf("backup meta.db = %v, err = %v", backups, err)
	}
	if _, err := os.Stat(pendingJSON(dir)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("pending marker still exists: %v", err)
	}
	last, err := Last(dir)
	if err != nil || last == nil || last.Scope != MetaScope {
		t.Fatalf("last = %+v, err = %v", last, err)
	}
}

func TestApplyRollsBackWhenPendingIsBroken(t *testing.T) {
	dir, st := newStore(t)
	if _, err := st.CreateBucket("keep"); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	if _, err := StageMeta(dir, "broken.db", bytes.NewReader(snapshotAt(t, dir))); err != nil {
		t.Fatalf("stage: %v", err)
	}
	if err := os.Remove(filepath.Join(pendingDir(dir), "meta.db")); err != nil {
		t.Fatal(err)
	}

	applied, err := Apply(dir)
	if err == nil || applied {
		t.Fatalf("apply should fail, applied=%v err=%v", applied, err)
	}
	names := bucketNames(t, dir)
	if len(names) != 1 || names[0] != "keep" {
		t.Fatalf("original data was not restored: %v", names)
	}
}

func mustOpen(t *testing.T, dir string) *store.Store {
	t.Helper()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	return st
}

func snapshotAt(t *testing.T, dir string) []byte {
	t.Helper()
	st := mustOpen(t, dir)
	defer st.Close()
	return snapshot(t, st)
}

func TestStageRejectsSecondUpload(t *testing.T) {
	dir, st := newStore(t)
	snap := snapshot(t, st)
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := StageMeta(dir, "a.db", bytes.NewReader(snap)); err != nil {
		t.Fatal(err)
	}
	if _, err := StageMeta(dir, "b.db", bytes.NewReader(snap)); !errors.Is(err, ErrPendingExists) {
		t.Fatalf("second upload err = %v", err)
	}
	if err := Discard(dir); err != nil {
		t.Fatal(err)
	}
	if p, err := Status(dir); err != nil || p != nil {
		t.Fatalf("after discard: pending=%+v err=%v", p, err)
	}
}

func TestStageMetaRejectsForeignDatabase(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "objects"), 0o755); err != nil {
		t.Fatal(err)
	}
	bogus := filepath.Join(dir, "bogus.db")
	if err := os.WriteFile(bogus, []byte("not a database at all"), 0o600); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(bogus)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := StageMeta(dir, "bogus.db", bytes.NewReader(raw)); err == nil {
		t.Fatal("expected validation to fail")
	}
	if p, _ := Status(dir); p != nil {
		t.Fatalf("failed upload left a pending restore: %+v", p)
	}
}

func tarGz(t *testing.T, entries map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for name, body := range entries {
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(body)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestStageFullRejectsUnsafePaths(t *testing.T) {
	dir, st := newStore(t)
	snap := snapshot(t, st)
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"../evil.txt", "/abs.txt", "other/file.txt", "objects/../../evil.txt"} {
		entries := map[string]string{"meta.db": string(snap), name: "x"}
		if _, err := StageFull(dir, "bad.tar.gz", bytes.NewReader(tarGz(t, entries))); !errors.Is(err, ErrInvalidArchive) {
			t.Fatalf("%s: err = %v, want ErrInvalidArchive", name, err)
		}
	}
}

func TestStageAndApplyFull(t *testing.T) {
	dir, st := newStore(t)
	if _, err := st.CreateBucket("restored"); err != nil {
		t.Fatal(err)
	}
	snap := snapshot(t, st)
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	entries := map[string]string{
		"meta.db":        string(snap),
		"objects/aa/bb":  "object-bytes",
		"uploads/part-1": "part-bytes",
	}

	if _, err := StageFull(dir, "backup.tar.gz", bytes.NewReader(tarGz(t, entries))); err != nil {
		t.Fatalf("stage full: %v", err)
	}
	if applied, err := Apply(dir); err != nil || !applied {
		t.Fatalf("apply full: applied=%v err=%v", applied, err)
	}
	body, err := os.ReadFile(filepath.Join(dir, "objects", "aa", "bb"))
	if err != nil || string(body) != "object-bytes" {
		t.Fatalf("restored object = %q, err = %v", body, err)
	}
	if names := bucketNames(t, dir); len(names) != 1 || names[0] != "restored" {
		t.Fatalf("buckets = %v", names)
	}
}
