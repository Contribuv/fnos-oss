package s3

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// captureActivity installs an OnRequest hook and returns a pointer to the
// collected entries, newest last.
func captureActivity(s *Server) *[]AccessLog {
	logs := &[]AccessLog{}
	s.OnRequest = func(e AccessLog) { *logs = append(*logs, e) }
	return logs
}

func serve(s *Server, method, path string, header map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	for k, v := range header {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	return rec
}

// Health checks, CORS preflights and anonymous requests for a bucket that does
// not exist are noise, not storage activity.
func TestActivityLogSkipsProbes(t *testing.T) {
	s, _ := newTestServer(t)
	logs := captureActivity(s)

	if rec := serve(s, http.MethodGet, "/__health", nil); rec.Code != http.StatusOK {
		t.Fatalf("health status = %d, want 200", rec.Code)
	}
	if rec := serve(s, http.MethodOptions, "/some-bucket/some-key", map[string]string{
		"Origin":                        "http://example.com",
		"Access-Control-Request-Method": "GET",
	}); rec.Code != http.StatusOK {
		t.Fatalf("options status = %d, want 200", rec.Code)
	}
	if rec := serve(s, http.MethodGet, "/sw.js", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("anonymous missing bucket status = %d, want 403", rec.Code)
	}
	if len(*logs) != 0 {
		t.Fatalf("probe requests were logged: %+v", *logs)
	}
}

// Anonymous access to an existing bucket is still an access event: the object
// download in a public-read bucket and the denied attempt both belong in the
// activity list.
func TestActivityLogKeepsAnonymousAccess(t *testing.T) {
	s, key := newTestServer(t)
	logs := captureActivity(s)
	if _, err := s.Store.CreateBucket("pub"); err != nil {
		t.Fatalf("create bucket: %v", err)
	}
	if err := s.Store.SetBucketPolicy("pub", "public-read"); err != nil {
		t.Fatalf("set policy: %v", err)
	}
	if rec := doScoped(t, s, key, http.MethodPut, "/pub/hello.txt", "hello"); rec.Code != http.StatusOK {
		t.Fatalf("put status = %d, want 200", rec.Code)
	}
	if _, err := s.Store.CreateBucket("private"); err != nil {
		t.Fatalf("create private bucket: %v", err)
	}

	*logs = nil
	if rec := serve(s, http.MethodGet, "/pub/hello.txt", nil); rec.Code != http.StatusOK {
		t.Fatalf("public read status = %d, want 200", rec.Code)
	}
	if rec := serve(s, http.MethodGet, "/private/hello.txt", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("private read status = %d, want 403", rec.Code)
	}
	if len(*logs) != 2 {
		t.Fatalf("logged %d entries, want 2: %+v", len(*logs), *logs)
	}
	if (*logs)[0].Status != http.StatusOK || (*logs)[0].AccessKey != "" {
		t.Fatalf("public read entry = %+v", (*logs)[0])
	}
	if (*logs)[1].Status != http.StatusForbidden || (*logs)[1].Path != "/private/hello.txt" {
		t.Fatalf("denied entry = %+v", (*logs)[1])
	}
}

// Signed requests are always recorded, including the access key that made them.
func TestActivityLogKeepsAuthenticatedRequest(t *testing.T) {
	s, key := newTestServer(t)
	logs := captureActivity(s)

	if rec := doScoped(t, s, key, http.MethodGet, "/", ""); rec.Code != http.StatusOK {
		t.Fatalf("list buckets status = %d, want 200", rec.Code)
	}
	if len(*logs) != 1 {
		t.Fatalf("logged %d entries, want 1: %+v", len(*logs), *logs)
	}
	if (*logs)[0].AccessKey != key.AccessKey {
		t.Fatalf("access key = %q, want %q", (*logs)[0].AccessKey, key.AccessKey)
	}
}
