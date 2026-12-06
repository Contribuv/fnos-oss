package admin

import (
	"testing"
	"time"

	"fnososs/internal/s3"
)

func TestActivityListNewestFirst(t *testing.T) {
	a := NewActivity(10)
	now := time.Now()
	a.Add(s3.AccessLog{Time: now, Path: "/one"})
	a.Add(s3.AccessLog{Time: now, Path: "/two"})
	a.Add(s3.AccessLog{Time: now, Path: "/three"})

	if got := len(a.List(0)); got != 3 {
		t.Fatalf("List(0) returned %d entries, want 3", got)
	}
	got := a.List(2)
	if len(got) != 2 || got[0].Path != "/three" || got[1].Path != "/two" {
		t.Fatalf("List(2) = %#v, want newest-first /three and /two", got)
	}
}

func TestProxyLogKeepsNewestAndCapsSize(t *testing.T) {
	p := NewProxyLog(2)
	p.Add("ok", "started", "addr :9443")
	p.Add("warn", "reload failed", "permission denied")
	p.Add("ok", "reloaded", "s3.example.com")

	items := p.List(0)
	if len(items) != 2 {
		t.Fatalf("List(0) returned %d entries, want 2", len(items))
	}
	if items[0].Message != "reloaded" || items[1].Message != "reload failed" {
		t.Fatalf("events are not newest-first: %#v", items)
	}
	if items[1].Level != "warn" || items[1].Detail != "permission denied" {
		t.Fatalf("event fields lost: %#v", items[1])
	}
}

func TestProxyLogNormalizesLevel(t *testing.T) {
	p := NewProxyLog(5)
	p.Add("bogus", "message", "")
	if got := p.List(1)[0].Level; got != "ok" {
		t.Fatalf("unknown level = %q, want ok", got)
	}
}
