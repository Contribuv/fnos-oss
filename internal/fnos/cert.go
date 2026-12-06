// Package fnos reads certificates that the fnOS system already manages, so the
// built-in reverse proxy does not ask users to copy PEM files around.
package fnos

import (
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	defaultCertConf = "/usr/trim/etc/network_cert_all.conf"
	defaultSSLDir   = "/usr/trim/var/trim_connect/ssls"
)

const permissionHint = "应用无权读取证书私钥：请确认安装包的 config/privilege 包含 join-groups 的 www-data，重新安装或重启应用后生效。"

// Store reads fnOS certificate metadata and resolves the newest readable copy.
// The zero value is not usable; call DefaultStore or set both paths.
type Store struct {
	ConfPath string
	SSLDir   string
}

// DefaultStore points at the files managed by fnOS 系统设置 → 证书管理.
// The environment overrides exist for development on non-fnOS machines and
// for tests; production installs simply use the fixed fnOS paths.
func DefaultStore() *Store {
	conf := os.Getenv("FNOS_CERT_CONF")
	if conf == "" {
		conf = defaultCertConf
	}
	ssl := os.Getenv("FNOS_SSL_DIR")
	if ssl == "" {
		ssl = defaultSSLDir
	}
	return &Store{ConfPath: conf, SSLDir: ssl}
}

type certEntry struct {
	Domain      string   `json:"domain"`
	SAN         []string `json:"san"`
	Certificate string   `json:"certificate"`
	Fullchain   string   `json:"fullchain"`
	PrivateKey  string   `json:"privateKey"`
	ValidTo     int64    `json:"validTo"` // Unix milliseconds
	Used        bool     `json:"used"`
	Sum         string   `json:"sum"`
}

// Info is the public, read-only view returned to the admin console. File
// paths are deliberately hidden; users pick a domain, not a path.
type Info struct {
	Domain    string   `json:"domain"`
	SAN       []string `json:"sans"`
	ExpiresAt int64    `json:"expiresAt"`
	Expired   bool     `json:"expired"`
	Used      bool     `json:"used"`
	Readable  bool     `json:"readable"`
	Error     string   `json:"error,omitempty"`
}

func (s *Store) load() ([]certEntry, error) {
	if s == nil || s.ConfPath == "" {
		return nil, fmt.Errorf("未配置飞牛证书目录")
	}
	data, err := os.ReadFile(s.ConfPath)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, fmt.Errorf("未找到飞牛证书配置，请先在系统设置 → 证书管理中添加证书")
		}
		if errors.Is(err, fs.ErrPermission) {
			return nil, fmt.Errorf("%s", permissionHint)
		}
		return nil, fmt.Errorf("无法读取飞牛证书配置：%w", err)
	}
	var entries []certEntry
	if err := json.Unmarshal(data, &entries); err != nil {
		return nil, fmt.Errorf("飞牛证书配置格式异常：%w", err)
	}
	return entries, nil
}

func (e certEntry) paths() (string, string) {
	certPath := e.Fullchain
	if certPath == "" {
		certPath = e.Certificate
	}
	return certPath, e.PrivateKey
}

// List returns every certificate registered in fnOS, including unreadable or
// expired ones, so the console can explain what is wrong instead of silently
// hiding entries.
func (s *Store) List() ([]Info, error) {
	entries, err := s.load()
	if err != nil {
		return nil, err
	}
	now := time.Now().UnixMilli()
	infos := make([]Info, 0, len(entries))
	for _, e := range entries {
		_, _, loadErr := s.resolveEntry(e)
		info := Info{
			Domain:    e.Domain,
			SAN:       e.SAN,
			ExpiresAt: e.ValidTo,
			Expired:   e.ValidTo > 0 && now > e.ValidTo,
			Used:      e.Used,
			Readable:  loadErr == nil,
		}
		if loadErr != nil {
			info.Error = loadErr.Error()
		}
		infos = append(infos, info)
	}
	sort.SliceStable(infos, func(i, j int) bool {
		if infos[i].Used != infos[j].Used {
			return infos[i].Used
		}
		return infos[i].Domain < infos[j].Domain
	})
	return infos, nil
}

// Resolve finds the currently readable PEM pair for domain. fnOS rewrites the
// conf with a new timestamp directory after ACME renewal, so the recorded path
// can be stale; when it fails we scan the domain directory newest-first.
func (s *Store) Resolve(domain string) (certPath, keyPath string, err error) {
	domain = strings.TrimSpace(domain)
	if domain == "" {
		return "", "", fmt.Errorf("请选择要使用的飞牛证书")
	}
	entries, err := s.load()
	if err != nil {
		return "", "", err
	}
	return s.resolveEntries(entries, domain)
}

func (s *Store) resolveEntries(entries []certEntry, domain string) (certPath, keyPath string, err error) {
	entry, ok := findEntry(entries, domain)
	if !ok {
		return "", "", fmt.Errorf("未找到域名 %s 的证书，请先在飞牛系统设置 → 证书管理中添加", domain)
	}
	return s.resolveEntry(entry)
}

// resolveEntry handles one conf record. Keeping it separate means List and
// Resolve always agree on whether a certificate is readable, including the
// renewed-timestamp fallback.
func (s *Store) resolveEntry(entry certEntry) (certPath, keyPath string, err error) {
	domain := strings.TrimSpace(entry.Domain)
	certPath, keyPath = entry.paths()
	if certPath != "" && keyPath != "" {
		if _, err := tls.LoadX509KeyPair(certPath, keyPath); err == nil {
			return certPath, keyPath, nil
		}
	}

	// The conf may point at an old issuance directory. Rebuild the pair from
	// the filename that fnOS used, taking the newest readable timestamp.
	keyName := filepath.Base(entry.PrivateKey)
	if safeDomain(domain) && keyName != "" && keyName != "." {
		domainDir := filepath.Join(s.SSLDir, domain)
		children, readErr := os.ReadDir(domainDir)
		if readErr == nil {
			var stamps []int
			for _, child := range children {
				if !child.IsDir() {
					continue
				}
				n, err := strconv.Atoi(child.Name())
				if err == nil && n > 0 {
					stamps = append(stamps, n)
				}
			}
			sort.Sort(sort.Reverse(sort.IntSlice(stamps)))
			for _, stamp := range stamps {
				candCert := filepath.Join(domainDir, strconv.Itoa(stamp), "fullchain.crt")
				candKey := filepath.Join(domainDir, strconv.Itoa(stamp), keyName)
				if _, err := tls.LoadX509KeyPair(candCert, candKey); err == nil {
					return candCert, candKey, nil
				}
			}
		}
	}

	if certPath != "" && keyPath != "" {
		if _, err := tls.LoadX509KeyPair(certPath, keyPath); err != nil {
			return "", "", errors.New(certErrorText(err))
		}
	}
	return "", "", fmt.Errorf("证书文件不存在或不可读，请在飞牛系统设置 → 证书管理中对 %s 重新应用证书", domain)
}

// Certificate loads the PEM pair for use by tls.Config.
func (s *Store) Certificate(domain string) (tls.Certificate, error) {
	certPath, keyPath, err := s.Resolve(domain)
	if err != nil {
		return tls.Certificate{}, err
	}
	cert, err := tls.LoadX509KeyPair(certPath, keyPath)
	if err != nil {
		return tls.Certificate{}, errors.New(certErrorText(err))
	}
	return cert, nil
}

func findEntry(entries []certEntry, domain string) (certEntry, bool) {
	for _, e := range entries {
		if e.Domain == domain {
			return e, true
		}
		for _, san := range e.SAN {
			if san == domain {
				return e, true
			}
		}
	}
	return certEntry{}, false
}

func safeDomain(domain string) bool {
	return domain != "" && !strings.ContainsAny(domain, `/\`) && !strings.Contains(domain, "..")
}

func certErrorText(err error) string {
	if errors.Is(err, fs.ErrPermission) || strings.Contains(strings.ToLower(err.Error()), "permission") {
		return permissionHint
	}
	var pathErr *fs.PathError
	if errors.As(err, &pathErr) {
		return fmt.Sprintf("无法读取证书文件 %s：%v", pathErr.Path, pathErr.Err)
	}
	return "证书无法加载：" + err.Error()
}
