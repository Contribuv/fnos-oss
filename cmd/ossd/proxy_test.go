package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"fnososs/internal/fnos"
	"fnososs/internal/store"
)

func discardLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func TestBuiltinProxyTerminatesTLS(t *testing.T) {
	certs := testProxyCertStore(t)
	var proto, host string
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proto = r.Header.Get("X-Forwarded-Proto")
		host = r.Host
		w.WriteHeader(http.StatusNoContent)
	})
	port := freeTCPPort(t)
	srv, ln, err := newBuiltinProxy(store.Settings{
		ProxyEnabled: true, ProxyPort: port, ProxyCertDomain: "s3.example.com",
	}, certs, next, discardLogger(), nil, false)
	if err != nil {
		t.Fatalf("new proxy: %v", err)
	}
	defer func() {
		_ = srv.Shutdown(context.Background())
	}()
	go func() { _ = srv.Serve(ln) }()

	addr := fmt.Sprintf("127.0.0.1:%d", ln.Addr().(*net.TCPAddr).Port)
	client := &http.Client{Transport: &http.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
	}}
	resp, err := client.Get("https://" + addr + "/")
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	defer resp.Body.Close()

	if got := resp.Header.Get("X-Debug-Host"); got != addr {
		t.Fatalf("x-debug-host = %q, want %q", got, addr)
	}
	if proto != "https" {
		t.Fatalf("x-forwarded-proto = %q, want https", proto)
	}
	if host != addr {
		t.Fatalf("host = %q, want %q", host, addr)
	}
	if resp.TLS == nil {
		t.Fatal("expected TLS connection")
	}
}

func TestBuiltinProxyRequiresCertificate(t *testing.T) {
	certs := testProxyCertStore(t)
	_, _, err := newBuiltinProxy(store.Settings{ProxyEnabled: true, ProxyPort: freeTCPPort(t)}, certs, http.NotFoundHandler(), discardLogger(), nil, false)
	if err == nil {
		t.Fatal("expected error for missing certificate domain")
	}
}

func TestBuiltinProxyIsIPv4OnlyByDefault(t *testing.T) {
	certs := testProxyCertStore(t)
	srv, ln, err := newBuiltinProxy(store.Settings{
		ProxyEnabled: true, ProxyPort: freeTCPPort(t), ProxyCertDomain: "s3.example.com",
	}, certs, http.NotFoundHandler(), discardLogger(), nil, false)
	if err != nil {
		t.Fatalf("new proxy: %v", err)
	}
	defer func() { _ = srv.Close() }()
	addr, ok := ln.Addr().(*net.TCPAddr)
	if !ok {
		t.Fatalf("listener address = %T, want *net.TCPAddr", ln.Addr())
	}
	if addr.IP.To4() == nil || !addr.IP.Equal(net.IPv4zero) {
		t.Fatalf("default proxy listener = %s, want IPv4 wildcard 0.0.0.0", addr)
	}
}

func freeTCPPort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port
}

func testProxyCertStore(t *testing.T) *fnos.Store {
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
		"domain":     "s3.example.com",
		"san":        []string{"s3.example.com"},
		"fullchain":  certPath,
		"privateKey": keyPath,
		"validTo":    time.Now().Add(24 * time.Hour).UnixMilli(),
		"used":       true,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(confPath, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	return &fnos.Store{ConfPath: confPath, SSLDir: filepath.Join(root, "ssls")}
}
