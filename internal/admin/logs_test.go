package admin

import (
	"net/http"
	"strings"
	"testing"

	"fnososs/internal/logs"
)

func TestDownloadLogs(t *testing.T) {
	a := archiveAdmin(t)
	a.Cfg.DataDir = t.TempDir()

	w, err := logs.Open(a.Cfg.DataDir)
	if err != nil {
		t.Fatalf("open log: %v", err)
	}
	if _, err := w.Write([]byte("level=INFO msg=\"fnOS object storage started\"\n")); err != nil {
		t.Fatalf("write log: %v", err)
	}
	if err := w.Close(); err != nil {
		t.Fatalf("close log: %v", err)
	}

	rec := adminGet(t, a, "/api/logs")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") {
		t.Fatalf("content-type = %q", ct)
	}
	if cd := rec.Header().Get("Content-Disposition"); !strings.Contains(cd, "attachment") || !strings.Contains(cd, ".log") {
		t.Fatalf("content-disposition = %q", cd)
	}
	if !strings.Contains(rec.Body.String(), "fnOS object storage started") {
		t.Fatalf("body does not contain the log line: %q", rec.Body.String())
	}
}

func TestDownloadLogsWithoutFile(t *testing.T) {
	a := archiveAdmin(t)
	a.Cfg.DataDir = t.TempDir()

	rec := adminGet(t, a, "/api/logs")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404, body = %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "暂无运行日志") {
		t.Fatalf("body = %q", rec.Body.String())
	}
}
