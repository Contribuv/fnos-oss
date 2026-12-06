package admin

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestRestartCandidatesUseInstalledLifecyclePath(t *testing.T) {
	t.Setenv("TRIM_APPNAME", "fnos-oss")
	t.Setenv("TRIM_APPDEST", "/vol1/@appcenter/fnos-oss")
	t.Setenv("TRIM_PKGVAR", t.TempDir())

	got := restartCandidates()
	if len(got) < 2 {
		t.Fatalf("restartCandidates() = %#v, want at least the installed path and the target fallback", got)
	}
	if got[0] != "/var/apps/fnos-oss/cmd/main" {
		t.Fatalf("first candidate = %q, want /var/apps/fnos-oss/cmd/main", got[0])
	}
	wantFallback := filepath.Join("/vol1/@appcenter/fnos-oss", "cmd", "main")
	if got[1] != wantFallback {
		t.Fatalf("fallback candidate = %q, want %q", got[1], wantFallback)
	}
}

func TestRestartCandidatesDeriveAppnameFromDest(t *testing.T) {
	t.Setenv("TRIM_APPNAME", "")
	t.Setenv("TRIM_APPDEST", "/vol1/@appcenter/fnos-oss")
	t.Setenv("TRIM_PKGVAR", t.TempDir())

	got := restartCandidates()
	if len(got) == 0 || got[0] != "/var/apps/fnos-oss/cmd/main" {
		t.Fatalf("restartCandidates() = %#v, want /var/apps/fnos-oss/cmd/main first", got)
	}
}

func TestRestartCandidatesPreferRecordedScript(t *testing.T) {
	varDir := t.TempDir()
	t.Setenv("TRIM_PKGVAR", varDir)
	t.Setenv("TRIM_APPNAME", "fnos-oss")
	t.Setenv("TRIM_APPDEST", "/vol1/@appcenter/fnos-oss")
	if err := os.WriteFile(filepath.Join(varDir, "restart-script"), []byte("/var/apps/fnos-oss/cmd/main\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	got := restartCandidates()
	if len(got) == 0 || got[0] != "/var/apps/fnos-oss/cmd/main" {
		t.Fatalf("restartCandidates() = %#v, want the recorded path first", got)
	}
}

func TestRestartCandidatesRejectUnsafeRecordedScript(t *testing.T) {
	varDir := t.TempDir()
	t.Setenv("TRIM_PKGVAR", varDir)
	t.Setenv("TRIM_APPNAME", "fnos-oss")
	t.Setenv("TRIM_APPDEST", "/vol1/@appcenter/fnos-oss")
	if err := os.WriteFile(filepath.Join(varDir, "restart-script"), []byte("/tmp/cmd/main\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	if got := restartCandidates(); slices.Contains(got, "/tmp/cmd/main") {
		t.Fatalf("restartCandidates() = %#v, unsafe path must be ignored", got)
	}
}

func TestValidInstallScript(t *testing.T) {
	tests := []struct {
		path string
		want bool
	}{
		{"/var/apps/fnos-oss/cmd/main", true},
		{"/var/apps/fnos-oss/cmd/../cmd/main", true},
		{"/tmp/cmd/main", false},
		{"/var/apps/fnos-oss/other/main", false},
		{"/var/apps/fnos-oss/cmd/../../evil/main", false},
		{"/var/apps/fnos-oss/cmd/main.sh", false},
		{"", false},
	}
	for _, tt := range tests {
		if got := validInstallScript(tt.path); got != tt.want {
			t.Errorf("validInstallScript(%q) = %v, want %v", tt.path, got, tt.want)
		}
	}
}

func TestRestartScriptUnavailableWithoutLifecycleScript(t *testing.T) {
	t.Setenv("TRIM_APPNAME", "fnos-oss-missing-test")
	t.Setenv("TRIM_PKGVAR", t.TempDir())
	t.Setenv("TRIM_APPDEST", "")

	if script, ok := restartScript(); ok {
		t.Fatalf("restartScript() = %q, true, want false when cmd/main is absent", script)
	}
}
