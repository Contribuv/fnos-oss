package store

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"sort"
	"testing"
)

func newRootBucket(t *testing.T, s *Store, name string) string {
	t.Helper()
	root := filepath.Join(t.TempDir(), "shared")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateBucketAt(name, root); err != nil {
		t.Fatalf("create bucket at root: %v", err)
	}
	return root
}

func TestRootBucketWritesRealFiles(t *testing.T) {
	s := newTestStore(t)
	root := newRootBucket(t, s, "photos")

	putObject(t, s, "photos", "2024/trip/a.jpg", "hello")

	got, err := os.ReadFile(filepath.Join(root, "2024", "trip", "a.jpg"))
	if err != nil {
		t.Fatalf("object not written to the folder: %v", err)
	}
	if string(got) != "hello" {
		t.Fatalf("file content = %q, want hello", got)
	}

	obj, err := s.GetObject("photos", "2024/trip/a.jpg")
	if err != nil {
		t.Fatalf("get object: %v", err)
	}
	if obj.Size != 5 || obj.ContentType != "text/plain" {
		t.Fatalf("metadata = %+v", obj)
	}
}

func TestRootBucketSeesExternalFiles(t *testing.T) {
	s := newTestStore(t)
	root := newRootBucket(t, s, "photos")

	// Something the user dropped in through the file manager.
	if err := os.MkdirAll(filepath.Join(root, "inbox"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "inbox", "note.txt"), []byte("hi"), 0o644); err != nil {
		t.Fatal(err)
	}

	res, err := s.ListObjects("photos", "", "/", "", 100)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(res.CommonPrefixes) != 1 || res.CommonPrefixes[0] != "inbox/" {
		t.Fatalf("common prefixes = %v", res.CommonPrefixes)
	}

	res, err = s.ListObjects("photos", "inbox/", "", "", 100)
	if err != nil {
		t.Fatalf("list prefix: %v", err)
	}
	if keys := listKeys(res); len(keys) != 1 || keys[0] != "inbox/note.txt" {
		t.Fatalf("keys = %v", keys)
	}

	f, obj, err := s.OpenObject("photos", "inbox/note.txt")
	if err != nil {
		t.Fatalf("open external file: %v", err)
	}
	defer f.Close()
	body, _ := io.ReadAll(f)
	if string(body) != "hi" || obj.Size != 2 {
		t.Fatalf("external read = %q size %d", body, obj.Size)
	}
}

func TestRootBucketDeleteAndPrune(t *testing.T) {
	s := newTestStore(t)
	root := newRootBucket(t, s, "photos")
	putObject(t, s, "photos", "a/b/c.txt", "x")

	if _, err := s.DeleteObject("photos", "a/b/c.txt"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "a", "b", "c.txt")); !os.IsNotExist(err) {
		t.Fatalf("file still exists: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "a")); !os.IsNotExist(err) {
		t.Fatalf("empty folders were not pruned: %v", err)
	}

	existed, err := s.DeleteObject("photos", "a/b/c.txt")
	if err != nil || existed {
		t.Fatalf("second delete = %v, %v", existed, err)
	}
}

func TestRootBucketRejectsTraversal(t *testing.T) {
	s := newTestStore(t)
	newRootBucket(t, s, "photos")

	f, err := s.TempFile()
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.WriteString(f, "x")
	_ = f.Close()

	for _, key := range []string{"../escape", "a/../../b", "/etc/passwd", "a//b"} {
		if err := s.SaveObjectFile("photos", Object{Key: key}, f.Name()); !errors.Is(err, ErrInvalidKey) {
			t.Errorf("key %q: err = %v, want ErrInvalidKey", key, err)
		}
	}
}

func TestRootBucketKeyConflict(t *testing.T) {
	s := newTestStore(t)
	newRootBucket(t, s, "photos")
	putObject(t, s, "photos", "a", "file")

	f, err := s.TempFile()
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.WriteString(f, "y")
	_ = f.Close()
	if err := s.SaveObjectFile("photos", Object{Key: "a/b"}, f.Name()); !errors.Is(err, ErrKeyConflict) {
		t.Fatalf("nested key under a file: err = %v, want ErrKeyConflict", err)
	}
}

func TestRootBucketListPaging(t *testing.T) {
	s := newTestStore(t)
	newRootBucket(t, s, "photos")
	for _, k := range []string{"a.txt", "b.txt", "c.txt"} {
		putObject(t, s, "photos", k, k)
	}

	first, err := s.ListObjects("photos", "", "", "", 2)
	if err != nil {
		t.Fatal(err)
	}
	if !first.IsTruncated || first.NextMarker != "b.txt" {
		t.Fatalf("first page = %+v", first)
	}
	second, err := s.ListObjects("photos", "", "", first.NextMarker, 2)
	if err != nil {
		t.Fatal(err)
	}
	if keys := listKeys(second); len(keys) != 1 || keys[0] != "c.txt" {
		t.Fatalf("second page keys = %v", keys)
	}
}

func TestRootBucketDelimiterNested(t *testing.T) {
	s := newTestStore(t)
	newRootBucket(t, s, "photos")
	for _, k := range []string{"x/1.txt", "x/2.txt", "y/3.txt", "top.txt"} {
		putObject(t, s, "photos", k, k)
	}
	res, err := s.ListObjects("photos", "", "/", "", 100)
	if err != nil {
		t.Fatal(err)
	}
	got := append([]string{}, res.CommonPrefixes...)
	sort.Strings(got)
	if len(got) != 2 || got[0] != "x/" || got[1] != "y/" {
		t.Fatalf("prefixes = %v", got)
	}
	if keys := listKeys(res); len(keys) != 1 || keys[0] != "top.txt" {
		t.Fatalf("objects = %v", keys)
	}
}

func TestRootPathCannotBeShared(t *testing.T) {
	s := newTestStore(t)
	root := newRootBucket(t, s, "photos")
	if _, err := s.CreateBucketAt("backup", root); !errors.Is(err, ErrRootPathInUse) {
		t.Fatalf("second bucket on same root: err = %v", err)
	}
}

func TestDeleteRootBucketKeepsFolder(t *testing.T) {
	s := newTestStore(t)
	root := newRootBucket(t, s, "photos")
	if err := s.DeleteBucket("photos"); err != nil {
		t.Fatalf("delete empty bucket: %v", err)
	}
	if _, err := os.Stat(root); err != nil {
		t.Fatalf("bucket folder should stay: %v", err)
	}

	if _, err := s.CreateBucketAt("photos", root); err != nil {
		t.Fatalf("recreate bucket: %v", err)
	}
	putObject(t, s, "photos", "keep.txt", "x")
	if err := s.DeleteBucket("photos"); !errors.Is(err, ErrBucketNotEmpty) {
		t.Fatalf("delete non-empty bucket: err = %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "keep.txt")); err != nil {
		t.Fatalf("object file was removed: %v", err)
	}
}

// Moving a bucket to another folder is how a restored data volume is reconnected
// on a different NAS, where the same files usually sit under a new path.
func TestSetBucketRootRepointsFolder(t *testing.T) {
	s := newTestStore(t)
	first := newRootBucket(t, s, "photos")
	putObject(t, s, "photos", "a.txt", "one")
	if err := os.WriteFile(filepath.Join(first, "old.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	second := filepath.Join(t.TempDir(), "moved")
	if err := os.MkdirAll(second, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(second, "restored.txt"), []byte("y"), 0o644); err != nil {
		t.Fatal(err)
	}

	b, err := s.SetBucketRoot("photos", second)
	if err != nil {
		t.Fatalf("set root: %v", err)
	}
	want, err := filepath.EvalSymlinks(second)
	if err != nil {
		t.Fatal(err)
	}
	if b.RootPath != want {
		t.Fatalf("rootPath = %q, want %q", b.RootPath, want)
	}

	res, err := s.ListObjects("photos", "", "", "", 100)
	if err != nil {
		t.Fatalf("list after move: %v", err)
	}
	keys := listKeys(res)
	if len(keys) != 1 || keys[0] != "restored.txt" {
		t.Fatalf("keys after repoint = %v, want [restored.txt]", keys)
	}

	// Switching back to the internal layout must not leave the folder binding.
	b, err = s.SetBucketRoot("photos", "")
	if err != nil {
		t.Fatalf("reset root: %v", err)
	}
	if b.RootPath != "" {
		t.Fatalf("rootPath = %q, want empty", b.RootPath)
	}
}

func TestSetBucketRootRejectsBoundFolder(t *testing.T) {
	s := newTestStore(t)
	first := newRootBucket(t, s, "alpha")
	other := filepath.Join(t.TempDir(), "beta")
	if err := os.MkdirAll(other, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateBucketAt("beta", other); err != nil {
		t.Fatalf("create beta: %v", err)
	}
	if _, err := s.SetBucketRoot("beta", first); !errors.Is(err, ErrRootPathInUse) {
		t.Fatalf("repoint onto a bound folder: err = %v, want ErrRootPathInUse", err)
	}
}

func TestCreateBucketRejectsUnauthorizedRoot(t *testing.T) {
	s := newTestStore(t)
	allowed := t.TempDir()
	s.SetAllowedRoots([]string{allowed})

	outside := t.TempDir()
	if _, err := s.CreateBucketAt("tmp", outside); !errors.Is(err, ErrRootPathUnauthorized) {
		t.Fatalf("outside root: err = %v, want ErrRootPathUnauthorized", err)
	}
	// A sibling whose name only starts with the allowed path must not pass the
	// prefix check (e.g. /vol1/share vs /vol1/share-other).
	sibling := allowed + "-other"
	if err := os.MkdirAll(sibling, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateBucketAt("tmp", sibling); !errors.Is(err, ErrRootPathUnauthorized) {
		t.Fatalf("sibling root: err = %v, want ErrRootPathUnauthorized", err)
	}
}

func TestCreateBucketRequiresExistingFolder(t *testing.T) {
	s := newTestStore(t)
	allowed := t.TempDir()
	s.SetAllowedRoots([]string{allowed})

	missing := filepath.Join(allowed, "missing")
	if _, err := s.CreateBucketAt("tmp", missing); !errors.Is(err, ErrInvalidRootPath) {
		t.Fatalf("missing folder: err = %v, want ErrInvalidRootPath", err)
	}
	if _, err := os.Stat(missing); !os.IsNotExist(err) {
		t.Fatalf("store created the folder implicitly: %v", err)
	}
}

func TestCreateBucketRejectsSymlinkRootEscape(t *testing.T) {
	s := newTestStore(t)
	allowed := t.TempDir()
	s.SetAllowedRoots([]string{allowed})

	outside := t.TempDir()
	link := filepath.Join(allowed, "escape")
	if err := os.Symlink(outside, link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if _, err := s.CreateBucketAt("tmp", link); !errors.Is(err, ErrRootPathUnauthorized) {
		t.Fatalf("symlink root: err = %v, want ErrRootPathUnauthorized", err)
	}
}

func TestRootBucketRejectsSymlinkComponents(t *testing.T) {
	s := newTestStore(t)
	root := newRootBucket(t, s, "photos")

	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "link")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	f, err := s.TempFile()
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.WriteString(f, "x")
	_ = f.Close()

	if err := s.SaveObjectFile("photos", Object{Key: "link/evil.txt"}, f.Name()); !errors.Is(err, ErrInvalidKey) {
		t.Fatalf("write through symlink: err = %v, want ErrInvalidKey", err)
	}
	if _, err := s.GetObject("photos", "link/evil.txt"); !errors.Is(err, ErrInvalidKey) {
		t.Fatalf("read through symlink: err = %v, want ErrInvalidKey", err)
	}
	if _, err := os.Stat(filepath.Join(outside, "evil.txt")); !os.IsNotExist(err) {
		t.Fatalf("object escaped the bucket root: %v", err)
	}
}

func TestRootBucketRejectsListPrefixTraversal(t *testing.T) {
	s := newTestStore(t)
	newRootBucket(t, s, "photos")

	for _, prefix := range []string{"../", "sub/../../", "./"} {
		if _, err := s.ListObjects("photos", prefix, "", "", 100); !errors.Is(err, ErrInvalidKey) {
			t.Errorf("prefix %q: err = %v, want ErrInvalidKey", prefix, err)
		}
	}
}

func TestRootBucketRejectsRevokedAuthorization(t *testing.T) {
	s := newTestStore(t)
	root := newRootBucket(t, s, "photos")
	putObject(t, s, "photos", "a.txt", "x")

	// Revoke every root except an unrelated folder while the process is running.
	s.SetAllowedRoots([]string{t.TempDir()})
	if _, _, err := s.OpenObject("photos", "a.txt"); !errors.Is(err, ErrRootPathUnauthorized) {
		t.Fatalf("open after revoke: err = %v, want ErrRootPathUnauthorized", err)
	}
	if objects, size := s.BucketUsage("photos"); objects != 0 || size != 0 {
		t.Fatalf("usage after revoke = %d, %d, want 0, 0", objects, size)
	}
	// The bucket metadata can still be removed; its folder is left untouched.
	if err := s.DeleteBucket("photos"); err != nil {
		t.Fatalf("delete revoked bucket: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "a.txt")); err != nil {
		t.Fatalf("revoked folder should be left alone: %v", err)
	}
}

func TestRootBucketRejectsReplacedRootSymlink(t *testing.T) {
	s := newTestStore(t)
	root := newRootBucket(t, s, "photos")
	putObject(t, s, "photos", "a.txt", "x")

	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "a.txt"), []byte("y"), 0o644); err != nil {
		t.Fatal(err)
	}
	moved := root + "-real"
	if err := os.Rename(root, moved); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, root); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}

	if _, _, err := s.OpenObject("photos", "a.txt"); !errors.Is(err, ErrRootPathUnauthorized) {
		t.Fatalf("open through replaced root: err = %v, want ErrRootPathUnauthorized", err)
	}
}
