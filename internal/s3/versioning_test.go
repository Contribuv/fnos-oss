package s3

import (
	"net/http"
	"strings"
	"testing"
)

// Versioning is not implemented, so enabling it must not be acknowledged with a
// fake 200: clients would start expecting version IDs that are never created.
func TestPutVersioningIsHonest(t *testing.T) {
	s, _ := newTestServer(t)
	if _, err := s.Store.CreateBucket("docs"); err != nil {
		t.Fatalf("create bucket: %v", err)
	}

	enabled := `<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>`
	rec := doRequest(t, s, "PUT", "/docs?versioning=", enabled)
	if rec.Code != http.StatusNotImplemented {
		t.Fatalf("enable versioning status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "NotImplemented") {
		t.Fatalf("enable versioning body = %s", rec.Body.String())
	}

	suspended := `<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Suspended</Status></VersioningConfiguration>`
	if rec := doRequest(t, s, "PUT", "/docs?versioning=", suspended); rec.Code != http.StatusOK {
		t.Fatalf("suspend versioning status = %d, body = %s", rec.Code, rec.Body.String())
	}

	rec = doRequest(t, s, "GET", "/docs?versioning=", "")
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), "Enabled") {
		t.Fatalf("get versioning status = %d, body = %s", rec.Code, rec.Body.String())
	}
}
