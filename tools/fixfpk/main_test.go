package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type entry struct {
	name string
	mode int64
	dir  bool
	data string
}

func buildTar(t *testing.T, entries []entry) []byte {
	t.Helper()
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for _, e := range entries {
		hdr := &tar.Header{Name: e.name, Mode: e.mode, Size: int64(len(e.data))}
		if e.dir {
			hdr.Typeflag = tar.TypeDir
			hdr.Size = 0
		} else {
			hdr.Typeflag = tar.TypeReg
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatalf("write header %s: %v", e.name, err)
		}
		if !e.dir {
			if _, err := tw.Write([]byte(e.data)); err != nil {
				t.Fatalf("write %s: %v", e.name, err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatalf("close tar: %v", err)
	}
	return buf.Bytes()
}

func buildGz(t *testing.T, raw []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	if _, err := zw.Write(raw); err != nil {
		t.Fatalf("gzip write: %v", err)
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("gzip close: %v", err)
	}
	return buf.Bytes()
}

func readTar(t *testing.T, data []byte) map[string]*tar.Header {
	t.Helper()
	out := map[string]*tar.Header{}
	tr := tar.NewReader(bytes.NewReader(data))
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("read tar: %v", err)
		}
		h := *hdr
		out[hdr.Name] = &h
	}
	return out
}

func TestRewriteOuterModes(t *testing.T) {
	inner := buildTar(t, []entry{
		{name: "fnososs", mode: 0o666, data: "binary"},
		{name: "ui/", mode: 0o777, dir: true},
		{name: "ui/config", mode: 0o666, data: "{}"},
		{name: "ui/images/icon.png", mode: 0o666, data: "png"},
	})
	appTgz := buildGz(t, inner)

	outer := buildTar(t, []entry{
		{name: "cmd/", mode: 0o777, dir: true},
		{name: "cmd/main", mode: 0o666, data: "#!/bin/bash"},
		{name: "cmd/install_callback", mode: 0o666, data: "#!/bin/bash"},
		{name: "manifest", mode: 0o666, data: "appname=fnos-oss"},
		{name: "app.tgz", mode: 0o666, data: string(appTgz)},
	})

	var out bytes.Buffer
	entries, err := readEntries(bytes.NewReader(outer))
	if err != nil {
		t.Fatalf("readEntries: %v", err)
	}
	entries, err = rewriteEntries(entries)
	if err != nil {
		t.Fatalf("rewriteEntries: %v", err)
	}
	if err := writeEntries(&out, entries); err != nil {
		t.Fatalf("writeEntries: %v", err)
	}

	pkg := readTar(t, out.Bytes())
	want := map[string]int64{
		"cmd/":                 dirMode,
		"cmd/main":             execMode,
		"cmd/install_callback": execMode,
		"manifest":             regularMode,
		"app.tgz":              regularMode,
	}
	for name, mode := range want {
		hdr, ok := pkg[name]
		if !ok {
			t.Fatalf("missing entry %q", name)
		}
		if hdr.Mode != mode {
			t.Errorf("%s mode = %#o, want %#o", name, hdr.Mode, mode)
		}
	}

	zr, err := gzip.NewReader(bytes.NewReader(mustData(t, out.Bytes(), "app.tgz")))
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	innerOut := readTar(t, mustReadAll(t, zr))
	zr.Close()

	innerWant := map[string]int64{
		"fnososs":            execMode,
		"ui/":                dirMode,
		"ui/config":          regularMode,
		"ui/images/icon.png": regularMode,
	}
	for name, mode := range innerWant {
		hdr, ok := innerOut[name]
		if !ok {
			t.Fatalf("missing inner entry %q", name)
		}
		if hdr.Mode != mode {
			t.Errorf("inner %s mode = %#o, want %#o", name, hdr.Mode, mode)
		}
	}
}

func TestFixFile(t *testing.T) {
	inner := buildTar(t, []entry{
		{name: "fnososs", mode: 0o666, data: "binary"},
		{name: "ui/config", mode: 0o666, data: "{}"},
	})
	pkgTar := buildTar(t, []entry{
		{name: "cmd/main", mode: 0o666, data: "#!/bin/bash"},
		{name: "manifest", mode: 0o666, data: "appname=fnos-oss"},
		{name: "app.tgz", mode: 0o666, data: string(buildGz(t, inner))},
	})

	dir := t.TempDir()
	pkg := filepath.Join(dir, "test.fpk")
	if err := os.WriteFile(pkg, buildGz(t, pkgTar), 0o644); err != nil {
		t.Fatalf("write package: %v", err)
	}
	if err := fixFile(pkg, nil); err != nil {
		t.Fatalf("fixFile: %v", err)
	}

	data, err := os.ReadFile(pkg)
	if err != nil {
		t.Fatalf("read package: %v", err)
	}
	zr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	pkgBytes := mustReadAll(t, zr)
	zr.Close()

	pkgEntries := readTar(t, pkgBytes)
	if got := pkgEntries["cmd/main"].Mode; got != execMode {
		t.Errorf("cmd/main mode = %#o, want %#o", got, execMode)
	}
	if got := pkgEntries["manifest"].Mode; got != regularMode {
		t.Errorf("manifest mode = %#o, want %#o", got, regularMode)
	}
	if got := pkgEntries["app.tgz"].Mode; got != regularMode {
		t.Errorf("app.tgz mode = %#o, want %#o", got, regularMode)
	}

	innerZr, err := gzip.NewReader(bytes.NewReader(mustData(t, pkgBytes, "app.tgz")))
	if err != nil {
		t.Fatalf("inner gzip: %v", err)
	}
	innerEntries := readTar(t, mustReadAll(t, innerZr))
	innerZr.Close()
	if got := innerEntries["fnososs"].Mode; got != execMode {
		t.Errorf("fnososs mode = %#o, want %#o", got, execMode)
	}
}

func mustData(t *testing.T, raw []byte, name string) []byte {
	t.Helper()
	tr := tar.NewReader(bytes.NewReader(raw))
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			t.Fatalf("entry %q not found", name)
		}
		if err != nil {
			t.Fatalf("read tar: %v", err)
		}
		if hdr.Name == name {
			return mustReadAll(t, tr)
		}
	}
}

func mustReadAll(t *testing.T, r io.Reader) []byte {
	t.Helper()
	data, err := io.ReadAll(r)
	if err != nil {
		t.Fatalf("read all: %v", err)
	}
	return data
}

func TestSignPackage(t *testing.T) {
	inner := buildTar(t, []entry{
		{name: "fnososs", mode: 0o666, data: "binary"},
		{name: "ui/config", mode: 0o666, data: "{}"},
	})
	pkgTar := buildTar(t, []entry{
		{name: "cmd/main", mode: 0o666, data: "#!/bin/bash"},
		{name: "manifest", mode: 0o666, data: "appname=fnos-oss"},
		{name: "app.tgz", mode: 0o666, data: string(buildGz(t, inner))},
	})

	dir := t.TempDir()
	pkg := filepath.Join(dir, "signed.fpk")
	if err := os.WriteFile(pkg, buildGz(t, pkgTar), 0o644); err != nil {
		t.Fatalf("write package: %v", err)
	}

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "fnOS Development"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("create certificate: %v", err)
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPath := filepath.Join(dir, "developer.key")
	certPath := filepath.Join(dir, "developer.crt")
	if err := os.WriteFile(keyPath, keyPEM, 0o600); err != nil {
		t.Fatalf("write key: %v", err)
	}
	if err := os.WriteFile(certPath, certPEM, 0o644); err != nil {
		t.Fatalf("write cert: %v", err)
	}

	signer, err := loadSigner(keyPath, certPath)
	if err != nil {
		t.Fatalf("loadSigner: %v", err)
	}
	if err := fixFile(pkg, signer); err != nil {
		t.Fatalf("fixFile: %v", err)
	}

	entries := readPackage(t, pkg)
	byName := map[string]fpkEntry{}
	for _, e := range entries {
		byName[e.hdr.Name] = e
	}
	if got := byName["cmd/main"].hdr.Mode; got != execMode {
		t.Errorf("cmd/main mode = %#o, want %#o", got, execMode)
	}
	if got := byName["app.tgz"].hdr.Mode; got != regularMode {
		t.Errorf("app.tgz mode = %#o, want %#o", got, regularMode)
	}
	certEntry, ok := byName[certName]
	if !ok {
		t.Fatalf("missing %s", certName)
	}
	if !bytes.Equal(certEntry.data, certPEM) {
		t.Errorf("%s does not contain the developer certificate", certName)
	}

	checksumsEntry, ok := byName[checksumsName]
	if !ok {
		t.Fatalf("missing %s", checksumsName)
	}
	var checksums checksumsFile
	if err := json.Unmarshal(checksumsEntry.data, &checksums); err != nil {
		t.Fatalf("parse checksums: %v", err)
	}
	if checksums.Version != 1 || checksums.Hash != "sha256" {
		t.Errorf("checksums header = %d/%q", checksums.Version, checksums.Hash)
	}
	wantFiles := map[string]string{}
	for name, e := range byName {
		if e.hdr.Typeflag == tar.TypeDir || isMetaPath(name) {
			continue
		}
		sum := sha256.Sum256(e.data)
		wantFiles[name] = hex.EncodeToString(sum[:])
	}
	if len(checksums.Files) != len(wantFiles) {
		t.Errorf("checksums cover %d files, want %d", len(checksums.Files), len(wantFiles))
	}
	for i, f := range checksums.Files {
		if i > 0 && checksums.Files[i-1].Path >= f.Path {
			t.Errorf("checksums are not sorted: %q before %q", checksums.Files[i-1].Path, f.Path)
		}
		if want, ok := wantFiles[f.Path]; !ok || want != f.SHA256 {
			t.Errorf("checksum for %q = %q, want %q", f.Path, f.SHA256, want)
		}
	}

	signatureEntry, ok := byName[signatureName]
	if !ok {
		t.Fatalf("missing %s", signatureName)
	}
	var sig packageSignature
	if err := json.Unmarshal(signatureEntry.data, &sig); err != nil {
		t.Fatalf("parse signature: %v", err)
	}
	fingerprint := sha256.Sum256(der)
	if sig.Algorithm != "RSA-SHA256" || sig.CertificateSHA256 != hex.EncodeToString(fingerprint[:]) {
		t.Errorf("signature metadata = %q/%q", sig.Algorithm, sig.CertificateSHA256)
	}
	rawSig, err := base64.StdEncoding.DecodeString(sig.Signature)
	if err != nil {
		t.Fatalf("decode signature: %v", err)
	}
	message := signPrefix + sig.CertificateSHA256 + "\n" + string(checksumsEntry.data)
	digest := sha256.Sum256([]byte(message))
	if err := rsa.VerifyPKCS1v15(&key.PublicKey, crypto.SHA256, digest[:], rawSig); err != nil {
		t.Errorf("signature does not verify: %v", err)
	}
}

func readPackage(t *testing.T, name string) []fpkEntry {
	t.Helper()
	f, err := os.Open(name)
	if err != nil {
		t.Fatalf("open package: %v", err)
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	defer zr.Close()
	entries, err := readEntries(zr)
	if err != nil {
		t.Fatalf("read entries: %v", err)
	}
	return entries
}
