package admin

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"
)

func uploadRequest(t *testing.T, a *Admin, bucket, key string, body []byte) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, err := mw.CreateFormFile("file", key)
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	if _, err := fw.Write(body); err != nil {
		t.Fatalf("write form file: %v", err)
	}
	if err := mw.Close(); err != nil {
		t.Fatalf("close multipart writer: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/buckets/"+bucket+"/upload", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("X-Trim-Username", "admin")
	req.Header.Set("X-Trim-Userid", "1000")
	req.Header.Set("X-Trim-Isadmin", "true")
	rec := httptest.NewRecorder()
	a.ServeHTTP(rec, req)
	return rec
}

// The S3 endpoint enforces the configured per-object limit; the console upload
// path must not be a way around it.
func TestAdminUploadRespectsMaxUploadSize(t *testing.T) {
	a := archiveAdmin(t)
	if _, err := a.Store.CreateBucket("media"); err != nil {
		t.Fatalf("create bucket: %v", err)
	}
	settings, err := a.Store.Settings()
	if err != nil {
		t.Fatalf("read settings: %v", err)
	}
	settings.MaxUploadSize = 8
	if err := a.Store.SaveSettings(settings); err != nil {
		t.Fatalf("save settings: %v", err)
	}

	rec := uploadRequest(t, a, "media", "big.txt", []byte("0123456789"))
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized upload status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if _, err := a.Store.GetObject("media", "big.txt"); err == nil {
		t.Fatal("oversized upload was stored")
	}

	if rec := uploadRequest(t, a, "media", "ok.txt", []byte("12345678")); rec.Code != http.StatusOK {
		t.Fatalf("upload at limit status = %d, body = %s", rec.Code, rec.Body.String())
	}
}
