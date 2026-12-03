// Command fixfpk normalizes file modes inside a fnOS .fpk package.
//
// fnpack reads modes from the host filesystem. On Windows every entry ends up
// with 0666, which leaves lifecycle scripts and the server binary without an
// execute bit and marks all packaged files world-writable. This tool rewrites
// the tar headers (including the nested app.tgz) so the published package
// carries the modes a Linux installation expects.
//
// Rewriting app.tgz changes its bytes, which invalidates the checksums and the
// signature fnpack generated before the fix. When -key and -crt are given the
// tool therefore recreates META-INF/checksums.json, META-INF/signature.json and
// META-INF/developer.crt using the same format fnpack uses, so the package stays
// verifiable by the fnOS app center.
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
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"flag"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"strings"
	"time"
)

const (
	dirMode     = 0o755
	execMode    = 0o755
	regularMode = 0o644

	// signPrefix precedes the certificate fingerprint and the checksums file in
	// the message fnpack signs. Keep it byte-for-byte identical to fnpack, or
	// the app center rejects the package.
	signPrefix = "FNPACK-SIGNATURE-V1\n"

	metaDir       = "META-INF"
	checksumsName = "META-INF/checksums.json"
	signatureName = "META-INF/signature.json"
	certName      = "META-INF/developer.crt"
)

type fpkEntry struct {
	hdr  tar.Header
	data []byte
}

type fileChecksum struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
}

type checksumsFile struct {
	Version int            `json:"version"`
	Hash    string         `json:"hash"`
	Files   []fileChecksum `json:"files"`
}

type packageSignature struct {
	Version           int    `json:"version"`
	Algorithm         string `json:"algorithm"`
	CertificateSHA256 string `json:"certificate_sha256"`
	Signature         string `json:"signature"`
}

func main() {
	keyPath := flag.String("key", "", "developer private key (PEM) used to re-sign the package")
	certPath := flag.String("cert", "", "developer certificate (PEM) embedded in the package")
	flag.Usage = func() {
		fmt.Fprintln(os.Stderr, "usage: fixfpk [-key developer.key -cert developer.crt] <package.fpk> [...]")
	}
	flag.Parse()
	if flag.NArg() == 0 {
		flag.Usage()
		os.Exit(2)
	}
	if (*keyPath == "") != (*certPath == "") {
		fmt.Fprintln(os.Stderr, "fixfpk: -key and -cert must be given together")
		os.Exit(2)
	}

	var signer *certSigner
	if *keyPath != "" {
		var err error
		signer, err = loadSigner(*keyPath, *certPath)
		if err != nil {
			fmt.Fprintf(os.Stderr, "fixfpk: %v\n", err)
			os.Exit(1)
		}
	}

	for _, name := range flag.Args() {
		if err := fixFile(name, signer); err != nil {
			fmt.Fprintf(os.Stderr, "fix %s: %v\n", name, err)
			os.Exit(1)
		}
		if signer != nil {
			fmt.Printf("fixed and signed %s\n", name)
		} else {
			fmt.Printf("fixed %s\n", name)
		}
	}
}

func fixFile(name string, signer *certSigner) error {
	src, err := os.Open(name)
	if err != nil {
		return err
	}

	zr, err := gzip.NewReader(src)
	if err != nil {
		src.Close()
		return fmt.Errorf("读取 gzip: %w", err)
	}

	entries, err := readEntries(zr)
	if closeErr := zr.Close(); err == nil {
		err = closeErr
	}
	if closeErr := src.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	entries, err = rewriteEntries(entries)
	if err != nil {
		return err
	}
	if signer != nil {
		entries, err = signEntries(entries, signer)
		if err != nil {
			return err
		}
	}

	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	if err := writeEntries(zw, entries); err != nil {
		return err
	}
	if err := zw.Close(); err != nil {
		return err
	}

	tmp := name + ".tmp"
	if err := os.WriteFile(tmp, buf.Bytes(), 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, name); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

func readEntries(r io.Reader) ([]fpkEntry, error) {
	tr := tar.NewReader(r)
	var out []fpkEntry
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			return out, nil
		}
		if err != nil {
			return nil, err
		}
		h := *hdr
		var data []byte
		if hdr.Typeflag != tar.TypeDir {
			data, err = io.ReadAll(tr)
			if err != nil {
				return nil, err
			}
		}
		out = append(out, fpkEntry{hdr: h, data: data})
	}
}

// rewriteEntries fixes the permission bits and drops any META-INF written by a
// previous signer, which is regenerated from scratch.
func rewriteEntries(entries []fpkEntry) ([]fpkEntry, error) {
	kept := entries[:0]
	for _, e := range entries {
		if isMetaPath(e.hdr.Name) {
			continue
		}
		h := e.hdr
		h.Mode = outerMode(h.Name, &h)
		if path.Clean(strings.TrimPrefix(h.Name, "./")) == "app.tgz" {
			fixed, err := fixAppTgz(e.data)
			if err != nil {
				return nil, fmt.Errorf("rewrite app.tgz: %w", err)
			}
			e.data = fixed
			h.Size = int64(len(fixed))
		}
		e.hdr = h
		kept = append(kept, e)
	}
	return kept, nil
}

func isMetaPath(name string) bool {
	clean := path.Clean(strings.TrimPrefix(name, "./"))
	return clean == metaDir || strings.HasPrefix(clean, metaDir+"/")
}

// signEntries replaces META-INF with a checksums file covering every packaged
// file, a signature over that file, and the developer certificate.
func signEntries(entries []fpkEntry, signer *certSigner) ([]fpkEntry, error) {
	checksums := make([]fileChecksum, 0, len(entries))
	for _, e := range entries {
		if e.hdr.Typeflag == tar.TypeDir {
			continue
		}
		sum := sha256.Sum256(e.data)
		checksums = append(checksums, fileChecksum{
			Path:   path.Clean(strings.TrimPrefix(e.hdr.Name, "./")),
			SHA256: hex.EncodeToString(sum[:]),
		})
	}
	sort.Slice(checksums, func(i, j int) bool { return checksums[i].Path < checksums[j].Path })

	checksumsJSON, err := json.Marshal(checksumsFile{Version: 1, Hash: "sha256", Files: checksums})
	if err != nil {
		return nil, err
	}
	signature, err := signer.sign(checksumsJSON)
	if err != nil {
		return nil, err
	}
	signatureJSON, err := json.Marshal(packageSignature{
		Version:           1,
		Algorithm:         "RSA-SHA256",
		CertificateSHA256: signer.fingerprint,
		Signature:         signature,
	})
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	add := func(name string, mode int64, data []byte) {
		entries = append(entries, fpkEntry{
			hdr: tar.Header{
				Typeflag: tar.TypeReg,
				Name:     name,
				Mode:     mode,
				Size:     int64(len(data)),
				ModTime:  now,
				Format:   tar.FormatPAX,
			},
			data: data,
		})
	}
	add(metaDir+"/", dirMode, nil)
	entries[len(entries)-1].hdr.Typeflag = tar.TypeDir
	entries[len(entries)-1].hdr.Size = 0
	add(checksumsName, regularMode, checksumsJSON)
	add(signatureName, regularMode, signatureJSON)
	add(certName, regularMode, signer.certPEM)
	return entries, nil
}

func writeEntries(w io.Writer, entries []fpkEntry) error {
	tw := tar.NewWriter(w)
	for _, e := range entries {
		h := e.hdr
		if err := tw.WriteHeader(&h); err != nil {
			return err
		}
		if h.Typeflag == tar.TypeDir || len(e.data) == 0 {
			continue
		}
		if _, err := tw.Write(e.data); err != nil {
			return err
		}
	}
	return tw.Close()
}

func outerMode(name string, hdr *tar.Header) int64 {
	if hdr.Typeflag == tar.TypeDir {
		return dirMode
	}
	clean := path.Clean(strings.TrimPrefix(name, "./"))
	if strings.HasPrefix(clean, "cmd/") {
		return execMode
	}
	if clean == "app/fnososs" {
		return execMode
	}
	return regularMode
}

func innerMode(name string, hdr *tar.Header) int64 {
	if hdr.Typeflag == tar.TypeDir {
		return dirMode
	}
	clean := path.Clean(strings.TrimPrefix(name, "./"))
	if clean == "fnososs" {
		return execMode
	}
	return regularMode
}

// fixAppTgz re-packs the gzipped application archive with normalized modes.
func fixAppTgz(data []byte) ([]byte, error) {
	zr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	defer zr.Close()

	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(zw)
	tr := tar.NewReader(zr)

	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		h := *hdr
		h.Mode = innerMode(h.Name, &h)
		if err := tw.WriteHeader(&h); err != nil {
			return nil, err
		}
		if _, err := io.Copy(tw, tr); err != nil {
			return nil, err
		}
	}
	if err := tw.Close(); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

type certSigner struct {
	key         *rsa.PrivateKey
	certPEM     []byte
	fingerprint string // lowercase hex SHA-256 of the DER certificate
}

func loadSigner(keyPath, certPath string) (*certSigner, error) {
	keyPEM, err := os.ReadFile(keyPath)
	if err != nil {
		return nil, fmt.Errorf("读取私钥: %w", err)
	}
	key, err := parsePrivateKey(keyPEM)
	if err != nil {
		return nil, err
	}

	certPEM, err := os.ReadFile(certPath)
	if err != nil {
		return nil, fmt.Errorf("读取证书: %w", err)
	}
	block, _ := pem.Decode(certPEM)
	if block == nil || block.Type != "CERTIFICATE" {
		return nil, fmt.Errorf("证书 %s 不是 PEM 编码的 CERTIFICATE", certPath)
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("解析证书: %w", err)
	}
	pub, ok := cert.PublicKey.(*rsa.PublicKey)
	if !ok {
		return nil, fmt.Errorf("证书公钥不是 RSA")
	}
	if pub.N.Cmp(key.N) != 0 || pub.E != key.E {
		return nil, fmt.Errorf("私钥与证书不匹配")
	}
	if time.Now().After(cert.NotAfter) {
		return nil, fmt.Errorf("证书已过期（%s）", cert.NotAfter.Format("2006-01-02"))
	}
	sum := sha256.Sum256(cert.Raw)
	return &certSigner{
		key:         key,
		certPEM:     certPEM,
		fingerprint: hex.EncodeToString(sum[:]),
	}, nil
}

func parsePrivateKey(pemData []byte) (*rsa.PrivateKey, error) {
	block, _ := pem.Decode(pemData)
	if block == nil {
		return nil, fmt.Errorf("私钥不是 PEM 编码")
	}
	switch block.Type {
	case "RSA PRIVATE KEY":
		return x509.ParsePKCS1PrivateKey(block.Bytes)
	case "PRIVATE KEY":
		key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("解析私钥: %w", err)
		}
		rsaKey, ok := key.(*rsa.PrivateKey)
		if !ok {
			return nil, fmt.Errorf("私钥不是 RSA")
		}
		return rsaKey, nil
	default:
		return nil, fmt.Errorf("不支持的私钥类型 %q", block.Type)
	}
}

func (s *certSigner) sign(checksumsJSON []byte) (string, error) {
	message := signPrefix + s.fingerprint + "\n" + string(checksumsJSON)
	digest := sha256.Sum256([]byte(message))
	sig, err := rsa.SignPKCS1v15(rand.Reader, s.key, crypto.SHA256, digest[:])
	if err != nil {
		return "", fmt.Errorf("签名失败: %w", err)
	}
	return base64.StdEncoding.EncodeToString(sig), nil
}
