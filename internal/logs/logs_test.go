package logs

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWriterRotatesAndKeepsPrevious(t *testing.T) {
	dir := t.TempDir()
	w, err := openLimited(dir, 20)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = w.Close() })

	if _, err := w.Write([]byte("first-entry\n")); err != nil {
		t.Fatalf("write first: %v", err)
	}
	if _, err := w.Write([]byte("second-entry\n")); err != nil {
		t.Fatalf("write second: %v", err)
	}

	prev, err := os.ReadFile(Path(dir) + ".1")
	if err != nil {
		t.Fatalf("read rotated file: %v", err)
	}
	if string(prev) != "first-entry\n" {
		t.Fatalf("rotated file = %q, want first-entry", prev)
	}
	cur, err := os.ReadFile(Path(dir))
	if err != nil {
		t.Fatalf("read active file: %v", err)
	}
	if string(cur) != "second-entry\n" {
		t.Fatalf("active file = %q, want second-entry", cur)
	}
}

func TestWriterKeepsOversizedRecord(t *testing.T) {
	dir := t.TempDir()
	w, err := openLimited(dir, 4)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	defer w.Close()

	if _, err := w.Write([]byte("a record longer than the cap\n")); err != nil {
		t.Fatalf("write: %v", err)
	}
	cur, err := os.ReadFile(Path(dir))
	if err != nil {
		t.Fatalf("read active file: %v", err)
	}
	if string(cur) != "a record longer than the cap\n" {
		t.Fatalf("active file = %q", cur)
	}
}

func TestReadMergesRotatedAndActive(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Dir(Path(dir)), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(Path(dir)+".1", []byte("old\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(Path(dir), []byte("new\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	got, err := Read(dir)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if string(got) != "old\nnew\n" {
		t.Fatalf("read = %q, want old+new in order", got)
	}
}

func TestReadMissingFiles(t *testing.T) {
	got, err := Read(t.TempDir())
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if len(got) != 0 {
		t.Fatalf("read = %q, want empty", got)
	}
}
