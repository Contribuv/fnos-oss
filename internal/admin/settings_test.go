package admin

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"fnososs/internal/fnos"
	"fnososs/internal/store"
)

func TestValidateProxySettings(t *testing.T) {
	certs := testCertStore(t)
	base := store.Settings{ProxyEnabled: true, ProxyPort: 9443, ProxyCertDomain: "s3.example.com"}
	cases := []struct {
		name    string
		mutate  func(*store.Settings)
		wantErr string
	}{
		{"disabled without certificate", func(s *store.Settings) {
			s.ProxyEnabled = false
			s.ProxyCertDomain = ""
		}, ""},
		{"port zero", func(s *store.Settings) { s.ProxyPort = 0 }, "端口无效"},
		{"port too large", func(s *store.Settings) { s.ProxyPort = 70000 }, "端口无效"},
		{"port collides with s3", func(s *store.Settings) { s.ProxyPort = 9100 }, "不能与 S3 端口相同"},
		{"enabled without certificate", func(s *store.Settings) { s.ProxyCertDomain = "" }, "请选择飞牛证书"},
		{"unknown certificate", func(s *store.Settings) { s.ProxyCertDomain = "nope.example.com" }, "无法使用所选证书"},
		{"valid", func(s *store.Settings) {}, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := base
			tc.mutate(&s)
			err := validateProxySettings(s, 9100, certs)
			if tc.wantErr == "" {
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("error = %v, want substring %q", err, tc.wantErr)
			}
		})
	}
}

func TestProxyPublicEndpoint(t *testing.T) {
	cases := []struct {
		domain string
		port   int
		want   string
	}{
		{"s3.example.com", 9443, "https://s3.example.com:9443"},
		{"s3.example.com", 443, "https://s3.example.com"},
		{"*.example.com", 9443, "https://example.com:9443"},
		{"  s3.example.com  ", 9443, "https://s3.example.com:9443"},
		{"s3.example.com", 0, "https://s3.example.com:9443"},
		{"", 9443, ""},
	}
	for _, tc := range cases {
		if got := proxyPublicEndpoint(tc.domain, tc.port); got != tc.want {
			t.Fatalf("proxyPublicEndpoint(%q, %d) = %q, want %q", tc.domain, tc.port, got, tc.want)
		}
	}
}

// testCertStore creates a minimal fnOS-style certificate directory: a conf
// entry plus a readable PEM pair.
func testCertStore(t *testing.T) *fnos.Store {
	t.Helper()
	root := t.TempDir()
	sslDir := filepath.Join(root, "ssls", "s3.example.com", "1700000000")
	if err := os.MkdirAll(sslDir, 0o755); err != nil {
		t.Fatal(err)
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "s3.example.com"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:     []string{"s3.example.com"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, &tmpl, &tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	certPath := filepath.Join(sslDir, "fullchain.crt")
	keyPath := filepath.Join(sslDir, "privkey.pem")
	if err := os.WriteFile(certPath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER}), 0o600); err != nil {
		t.Fatal(err)
	}
	confPath := filepath.Join(root, "network_cert_all.conf")
	raw, err := json.Marshal([]map[string]any{{
		"domain":      "s3.example.com",
		"san":         []string{"s3.example.com"},
		"fullchain":   certPath,
		"privateKey":  keyPath,
		"validTo":     time.Now().Add(24 * time.Hour).UnixMilli(),
		"used":        true,
		"certificate": certPath,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(confPath, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	return &fnos.Store{ConfPath: confPath, SSLDir: filepath.Join(root, "ssls")}
}
