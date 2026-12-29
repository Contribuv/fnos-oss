package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestListenIPv6DefaultsOff(t *testing.T) {
	t.Setenv("OSS_LISTEN_IPV6", "")
	path := filepath.Join(t.TempDir(), "oss.json")
	if err := os.WriteFile(path, []byte(`{"listen_host":"0.0.0.0","port":19100}`), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if cfg.ListenIPv6 {
		t.Fatal("IPv6 must be disabled when the config file has no listen_ipv6 field")
	}
	if got, want := cfg.ListenNetwork(), "tcp4"; got != want {
		t.Fatalf("ListenNetwork() = %q, want %q", got, want)
	}
	if got, want := cfg.ListenAddr(), "0.0.0.0:19100"; got != want {
		t.Fatalf("ListenAddr() = %q, want %q", got, want)
	}
}

func TestListenIPv6Enabled(t *testing.T) {
	t.Setenv("OSS_LISTEN_IPV6", "")
	path := filepath.Join(t.TempDir(), "oss.json")
	if err := os.WriteFile(path, []byte(`{"listen_host":"0.0.0.0","listen_ipv6":true,"port":19101}`), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if !cfg.ListenIPv6 {
		t.Fatal("expected IPv6 enabled")
	}
	if got, want := cfg.ListenNetwork(), "tcp"; got != want {
		t.Fatalf("ListenNetwork() = %q, want %q", got, want)
	}
	if got, want := cfg.ListenAddr(), ":19101"; got != want {
		t.Fatalf("ListenAddr() = %q, want %q", got, want)
	}
}

func TestListenIPv6EnvOverride(t *testing.T) {
	t.Setenv("OSS_LISTEN_IPV6", "true")
	cfg, err := Load(filepath.Join(t.TempDir(), "missing.json"))
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if !cfg.ListenIPv6 {
		t.Fatal("OSS_LISTEN_IPV6=true did not enable IPv6")
	}
}

func TestListenAddrKeepsIPv4OnlyPolicy(t *testing.T) {
	cases := []struct {
		name string
		cfg  Config
		want string
	}{
		{"empty host", Config{Port: 9100}, "0.0.0.0:9100"},
		{"ipv6 wildcard disabled", Config{ListenHost: "::", Port: 9100}, "0.0.0.0:9100"},
		{"ipv6 literal disabled", Config{ListenHost: "fe80::1", Port: 9100}, "0.0.0.0:9100"},
		{"ipv4 literal", Config{ListenHost: "127.0.0.1", Port: 9100}, "127.0.0.1:9100"},
		{"ipv6 enabled wildcard", Config{ListenHost: "0.0.0.0", ListenIPv6: true, Port: 9100}, ":9100"},
		{"ipv6 enabled literal", Config{ListenHost: "::1", ListenIPv6: true, Port: 9100}, "[::1]:9100"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.cfg.ListenAddr(); got != tc.want {
				t.Fatalf("ListenAddr() = %q, want %q", got, tc.want)
			}
		})
	}
}
