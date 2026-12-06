package admin

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"fnososs/internal/store"
)

func writeTypedObject(t *testing.T, a *Admin, bucket, key, contentType, body string) {
	t.Helper()
	src, err := a.Store.TempFile()
	if err != nil {
		t.Fatalf("temp file: %v", err)
	}
	if _, err := src.WriteString(body); err != nil {
		t.Fatal(err)
	}
	if err := src.Close(); err != nil {
		t.Fatal(err)
	}
	meta := store.Object{
		Key: key, Size: int64(len(body)), ETag: strings.Repeat("b", 32),
		ContentType: contentType, ModTime: time.Now(),
	}
	if err := a.Store.SaveObjectFile(bucket, meta, src.Name()); err != nil {
		t.Fatalf("save object: %v", err)
	}
}

func objectURL(bucket, key, query string) string {
	return "/api/buckets/" + url.PathEscape(bucket) + "/object?key=" + url.QueryEscape(key) + query
}

// The console previews images and video inline, but must never render uploaded
// HTML in its own origin.
func TestGetObjectContentDisposition(t *testing.T) {
	a := archiveAdmin(t)
	if _, err := a.Store.CreateBucket("media"); err != nil {
		t.Fatalf("create bucket: %v", err)
	}
	writeTypedObject(t, a, "media", "相册/照片.png", "image/png", "png-bytes")
	writeTypedObject(t, a, "media", "index.html", "text/html; charset=utf-8", "<script>alert(1)</script>")
	writeTypedObject(t, a, "media", "logo.svg", "image/svg+xml", "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>")

	cases := []struct {
		name     string
		target   string
		wantDisp string
	}{
		{"image inline", objectURL("media", "相册/照片.png", ""), "inline"},
		{"image download", objectURL("media", "相册/照片.png", "&download=1"), "attachment"},
		{"html forced download", objectURL("media", "index.html", ""), "attachment"},
		{"svg inline", objectURL("media", "logo.svg", ""), "inline"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := adminGet(t, a, tc.target)
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
			}
			cd := rec.Header().Get("Content-Disposition")
			if !strings.HasPrefix(cd, tc.wantDisp) {
				t.Fatalf("content-disposition = %q, want %q", cd, tc.wantDisp)
			}
			if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
				t.Fatalf("x-content-type-options = %q", got)
			}
		})
	}

	svg := adminGet(t, a, objectURL("media", "logo.svg", ""))
	if got := svg.Header().Get("Content-Security-Policy"); got != "sandbox" {
		t.Fatalf("svg csp = %q", got)
	}
}

// Video previews seek with Range requests, so the endpoint must keep the
// partial-content behaviour http.ServeContent provides.
func TestGetObjectSupportsRange(t *testing.T) {
	a := archiveAdmin(t)
	if _, err := a.Store.CreateBucket("media"); err != nil {
		t.Fatalf("create bucket: %v", err)
	}
	body := "0123456789"
	writeTypedObject(t, a, "media", "clip.mp4", "video/mp4", body)

	req := httptest.NewRequest(http.MethodGet, objectURL("media", "clip.mp4", ""), nil)
	req.Header.Set("X-Trim-Username", "admin")
	req.Header.Set("X-Trim-Userid", "1000")
	req.Header.Set("X-Trim-Isadmin", "true")
	req.Header.Set("Range", "bytes=2-4")
	rec := httptest.NewRecorder()
	a.ServeHTTP(rec, req)

	if rec.Code != http.StatusPartialContent {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if got := rec.Body.String(); got != "234" {
		t.Fatalf("body = %q", got)
	}
	if got := rec.Header().Get("Content-Range"); got != "bytes 2-4/10" {
		t.Fatalf("content-range = %q", got)
	}
}
