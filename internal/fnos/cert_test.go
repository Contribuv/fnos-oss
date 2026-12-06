package fnos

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
	"testing"
	"time"
)

func TestListAndResolveFollowRenewedCertificate(t *testing.T) {
	root := t.TempDir()
	confPath := filepath.Join(root, "network_cert_all.conf")
	sslDir := filepath.Join(root, "ssls")

	// The conf snapshot keeps pointing at an old issuance directory that no
	// longer exists; the readable pair lives under a newer timestamp.
	oldCert := filepath.Join(root, "old", "fullchain.crt")
	oldKey := filepath.Join(root, "old", "privkey.pem")
	writeCertPair(t, filepath.Join(sslDir, "s3.example.com", "1700000000"), "fullchain.crt", "privkey.pem", "s3.example.com")
	newerDir := filepath.Join(sslDir, "s3.example.com", "1800000000")
	writeCertPair(t, newerDir, "fullchain.crt", "privkey.pem", "s3.example.com")

	writeConf(t, confPath, []certEntry{{
		Domain: "s3.example.com", SAN: []string{"s3.example.com", "*.example.com"},
		Certificate: oldCert, Fullchain: oldCert, PrivateKey: oldKey,
		ValidTo: time.Now().Add(30 * 24 * time.Hour).UnixMilli(), Used: true, Sum: "abc",
	}})

	store := &Store{ConfPath: confPath, SSLDir: sslDir}
	infos, err := store.List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(infos) != 1 || !infos[0].Readable {
		t.Fatalf("List = %+v, want one readable cert", infos)
	}
	if !infos[0].Used || infos[0].Expired {
		t.Fatalf("flags = used:%v expired:%v", infos[0].Used, infos[0].Expired)
	}

	certPath, keyPath, err := store.Resolve("s3.example.com")
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if want := filepath.Join(newerDir, "fullchain.crt"); certPath != want {
		t.Fatalf("certPath = %q, want %q", certPath, want)
	}
	if want := filepath.Join(newerDir, "privkey.pem"); keyPath != want {
		t.Fatalf("keyPath = %q, want %q", keyPath, want)
	}

	if _, err := store.Certificate("s3.example.com"); err != nil {
		t.Fatalf("Certificate: %v", err)
	}
}

func TestListReportsMissingCertificate(t *testing.T) {
	root := t.TempDir()
	confPath := filepath.Join(root, "network_cert_all.conf")
	writeConf(t, confPath, []certEntry{{
		Domain: "gone.example.com", SAN: []string{"gone.example.com"},
		Fullchain:  filepath.Join(root, "missing", "fullchain.crt"),
		PrivateKey: filepath.Join(root, "missing", "privkey.pem"),
		ValidTo:    time.Now().Add(-time.Hour).UnixMilli(),
	}})

	store := &Store{ConfPath: confPath, SSLDir: filepath.Join(root, "ssls")}
	infos, err := store.List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(infos) != 1 || infos[0].Readable || infos[0].Error == "" {
		t.Fatalf("List = %+v, want unreadable cert with error", infos)
	}
	if !infos[0].Expired {
		t.Fatalf("Expired = false, want true")
	}
	if _, _, err := store.Resolve("gone.example.com"); err == nil {
		t.Fatal("Resolve succeeded, want error")
	}
}

func TestResolveUnknownDomain(t *testing.T) {
	root := t.TempDir()
	confPath := filepath.Join(root, "network_cert_all.conf")
	writeConf(t, confPath, nil)
	store := &Store{ConfPath: confPath, SSLDir: filepath.Join(root, "ssls")}
	if _, _, err := store.Resolve("nope.example.com"); err == nil {
		t.Fatal("Resolve succeeded, want error")
	}
}

func writeConf(t *testing.T, path string, entries []certEntry) {
	t.Helper()
	if entries == nil {
		entries = []certEntry{}
	}
	raw, err := json.Marshal(entries)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
}

func writeCertPair(t *testing.T, dir, certName, keyName string, dns ...string) (string, string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		Subject:      pkix.Name{CommonName: dns[0]},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:     dns,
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

	certPath := filepath.Join(dir, certName)
	keyPath := filepath.Join(dir, keyName)
	if err := os.WriteFile(certPath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER}), 0o600); err != nil {
		t.Fatal(err)
	}
	return certPath, keyPath
}
