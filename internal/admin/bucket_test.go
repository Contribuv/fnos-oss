package admin

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCreateBucketRejectsUnauthorizedFolder(t *testing.T) {
	// The handler refreshes authorisation from the environment and the fnOS
	// open API before creating a bucket. With neither source available, a real
	// folder outside /vol* must be rejected instead of becoming a bucket root.
	t.Setenv("TRIM_DATA_ACCESSIBLE_PATHS", "")
	a := archiveAdmin(t)
	outside := t.TempDir()

	req := httptest.NewRequest(http.MethodPost, "/api/buckets",
		strings.NewReader(`{"name":"tmp","rootPath":"`+strings.ReplaceAll(outside, `\`, `\\`)+`"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Trim-Username", "admin")
	req.Header.Set("X-Trim-Userid", "1000")
	req.Header.Set("X-Trim-Isadmin", "true")
	rec := httptest.NewRecorder()
	a.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403, body = %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "未授权") {
		t.Fatalf("body does not explain the missing authorisation: %s", rec.Body.String())
	}
	if _, err := a.Store.GetBucket("tmp"); err == nil {
		t.Fatal("bucket was created for an unauthorised folder")
	}
}

func TestListObjectsRejectsTraversalAndUnauthorizedRoot(t *testing.T) {
	a := archiveAdmin(t)
	root := filepath.Join(t.TempDir(), "photos")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Store.CreateBucketAt("photos", root); err != nil {
		t.Fatalf("create bucket: %v", err)
	}

	rec := adminGet(t, a, "/api/buckets/photos/objects?prefix=..%2F")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("traversal prefix status = %d, want 400, body = %s", rec.Code, rec.Body.String())
	}

	a.Store.SetAllowedRoots(nil)
	rec = adminGet(t, a, "/api/buckets/photos/objects")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("revoked root status = %d, want 403, body = %s", rec.Code, rec.Body.String())
	}
}
