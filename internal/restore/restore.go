// Package restore implements offline restoration of metadata and object data.
//
// A restore cannot swap bbolt's file while the server holds it open, so uploads
// are validated and staged under <dataDir>/.restore/pending. The next start of
// the process applies the staged files before store.Open opens meta.db. The
// previous data is moved aside instead of deleted, which keeps an accidental
// restore reversible.
package restore

import (
	"archive/tar"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"fnososs/internal/store"
)

const (
	// DirName holds staged uploads and the previous data of the last restore.
	DirName = ".restore"

	// MetaScope replaces only meta.db.
	MetaScope = "meta"
	// FullScope replaces meta.db, objects and uploads together.
	FullScope = "full"

	pendingDirName  = "pending"
	pendingJSONName = "pending.json"
	lastJSONName    = "last.json"

	// MaxMetaSize is generous for a metadata snapshot (normally a few MB) and
	// still small enough to reject an accidental upload of a full archive.
	MaxMetaSize = int64(1) << 30
	// MaxFullSize bounds both the compressed upload and the expanded archive.
	MaxFullSize = int64(64) << 30

	maxEntries = 1_000_000
)

var (
	ErrPendingExists  = errors.New("已有待应用的恢复包，请先取消或重启应用使其生效")
	ErrInvalidArchive = errors.New("归档包含不允许的文件或路径")
	ErrTooLarge       = errors.New("恢复包超过大小限制")
)

// Pending describes a validated restore waiting for the next process start.
type Pending struct {
	Scope   string    `json:"scope"`
	Created time.Time `json:"created"`
	Source  string    `json:"source"`
	Size    int64     `json:"size"`
}

// Result is written to last.json after a successful restore.
type Result struct {
	Scope   string    `json:"scope"`
	Source  string    `json:"source"`
	Applied time.Time `json:"applied"`
	Backup  string    `json:"backup"`
}

var stageMu sync.Mutex

func restoreDir(dataDir string) string  { return filepath.Join(dataDir, DirName) }
func pendingDir(dataDir string) string  { return filepath.Join(restoreDir(dataDir), pendingDirName) }
func pendingJSON(dataDir string) string { return filepath.Join(restoreDir(dataDir), pendingJSONName) }
func lastJSON(dataDir string) string    { return filepath.Join(restoreDir(dataDir), lastJSONName) }

// Status returns the staged restore, if any. A pending directory without its
// marker is reported as broken rather than silently applied.
func Status(dataDir string) (*Pending, error) {
	raw, err := os.ReadFile(pendingJSON(dataDir))
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			if _, statErr := os.Stat(pendingDir(dataDir)); statErr == nil {
				return nil, errors.New("恢复包缺少描述文件，请取消后重新上传")
			}
			return nil, nil
		}
		return nil, err
	}
	var p Pending
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, fmt.Errorf("恢复包描述文件损坏：%w", err)
	}
	if p.Scope != MetaScope && p.Scope != FullScope {
		return nil, fmt.Errorf("未知的恢复类型 %q", p.Scope)
	}
	return &p, nil
}

// Last returns the most recent applied restore, if it is still recorded.
func Last(dataDir string) (*Result, error) {
	raw, err := os.ReadFile(lastJSON(dataDir))
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	var r Result
	if err := json.Unmarshal(raw, &r); err != nil {
		return nil, nil
	}
	return &r, nil
}

// StageMeta stores an uploaded meta.db after checking it is a usable database.
func StageMeta(dataDir, source string, r io.Reader) (Pending, error) {
	return stage(dataDir, MetaScope, source, r, MaxMetaSize, func(dst string, body io.Reader) error {
		if err := writeLimited(filepath.Join(dst, "meta.db"), body, MaxMetaSize); err != nil {
			return err
		}
		return store.ValidateMetaDB(filepath.Join(dst, "meta.db"))
	})
}

// StageFull unpacks a backup produced by the admin console and validates its
// meta.db. Only meta.db, objects/ and uploads/ are accepted.
func StageFull(dataDir, source string, r io.Reader) (Pending, error) {
	return stage(dataDir, FullScope, source, r, MaxFullSize, func(dst string, body io.Reader) error {
		if _, err := extractTarGz(dst, body, MaxFullSize); err != nil {
			return err
		}
		return store.ValidateMetaDB(filepath.Join(dst, "meta.db"))
	})
}

func stage(dataDir, scope, source string, r io.Reader, maxBytes int64, build func(string, io.Reader) error) (Pending, error) {
	stageMu.Lock()
	defer stageMu.Unlock()

	if p, err := Status(dataDir); err != nil {
		return Pending{}, err
	} else if p != nil {
		return Pending{}, ErrPendingExists
	}
	if _, err := os.Stat(pendingDir(dataDir)); err == nil {
		return Pending{}, ErrPendingExists
	}

	root := restoreDir(dataDir)
	if err := os.MkdirAll(root, 0o700); err != nil {
		return Pending{}, fmt.Errorf("无法创建恢复目录：%w", err)
	}
	tmpDir, err := os.MkdirTemp(root, "staging-")
	if err != nil {
		return Pending{}, fmt.Errorf("无法创建恢复临时目录：%w", err)
	}
	defer os.RemoveAll(tmpDir)

	cr := &countingReader{r: r}
	if err := build(tmpDir, cr); err != nil {
		return Pending{}, err
	}
	p := Pending{
		Scope:   scope,
		Created: time.Now().UTC(),
		Source:  safeSource(source),
		Size:    cr.n,
	}
	if err := os.Rename(tmpDir, pendingDir(dataDir)); err != nil {
		return Pending{}, fmt.Errorf("无法保存恢复包：%w", err)
	}
	raw, _ := json.MarshalIndent(p, "", "  ")
	if err := os.WriteFile(pendingJSON(dataDir), raw, 0o600); err != nil {
		_ = os.RemoveAll(pendingDir(dataDir))
		return Pending{}, fmt.Errorf("无法写入恢复包描述：%w", err)
	}
	return p, nil
}

// Discard removes a staged restore.
func Discard(dataDir string) error {
	stageMu.Lock()
	defer stageMu.Unlock()
	if err := os.RemoveAll(pendingDir(dataDir)); err != nil {
		return err
	}
	if err := os.Remove(pendingJSON(dataDir)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// Apply installs a staged restore. It must run before store.Open. The current
// meta.db (and for full restores, objects/uploads) is moved to a timestamped
// backup directory so the operation can be undone manually.
func Apply(dataDir string) (bool, error) {
	p, err := Status(dataDir)
	if err != nil {
		return false, err
	}
	if p == nil {
		return false, nil
	}

	root := restoreDir(dataDir)
	stamp := time.Now().Format("20060102-150405")
	backupDir := filepath.Join(root, "backup-"+stamp)

	items := []string{"meta.db"}
	if p.Scope == FullScope {
		items = append(items, "objects", "uploads")
	}

	if err := os.MkdirAll(backupDir, 0o700); err != nil {
		return false, fmt.Errorf("无法创建恢复备份目录：%w", err)
	}

	moved := make([]string, 0, len(items))
	applied := make([]string, 0, len(items))
	rollback := func() {
		for _, name := range applied {
			_ = os.RemoveAll(filepath.Join(dataDir, name))
		}
		for _, name := range moved {
			_ = os.Rename(filepath.Join(backupDir, name), filepath.Join(dataDir, name))
		}
		_ = os.Remove(backupDir)
	}

	for _, name := range items {
		src := filepath.Join(dataDir, name)
		if _, err := os.Stat(src); err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			rollback()
			return false, err
		}
		if err := os.Rename(src, filepath.Join(backupDir, name)); err != nil {
			rollback()
			return false, fmt.Errorf("无法备份现有 %s：%w", name, err)
		}
		moved = append(moved, name)
	}

	if _, err := os.Stat(filepath.Join(pendingDir(dataDir), "meta.db")); err != nil {
		rollback()
		return false, errors.New("恢复包缺少 meta.db")
	}

	for _, name := range items {
		src := filepath.Join(pendingDir(dataDir), name)
		dst := filepath.Join(dataDir, name)
		if _, err := os.Stat(src); err != nil {
			if errors.Is(err, fs.ErrNotExist) && name != "meta.db" {
				// A full backup may legitimately contain no objects or uploads.
				if err := os.MkdirAll(dst, 0o755); err != nil {
					rollback()
					return false, err
				}
				applied = append(applied, name)
				continue
			}
			rollback()
			return false, fmt.Errorf("恢复包缺少 %s：%w", name, err)
		}
		if err := os.Rename(src, dst); err != nil {
			rollback()
			return false, fmt.Errorf("无法写入 %s：%w", name, err)
		}
		applied = append(applied, name)
	}

	if err := os.RemoveAll(pendingDir(dataDir)); err != nil {
		// The data is already in place; a leftover directory is harmless and is
		// cleaned up on the next start.
		_ = err
	}
	_ = os.Remove(pendingJSON(dataDir))

	res := Result{
		Scope:   p.Scope,
		Source:  p.Source,
		Applied: time.Now().UTC(),
		Backup:  filepath.Base(backupDir),
	}
	if raw, err := json.MarshalIndent(res, "", "  "); err == nil {
		_ = os.WriteFile(lastJSON(dataDir), raw, 0o600)
	}
	return true, nil
}

type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

func safeSource(name string) string {
	name = path.Base(strings.ReplaceAll(strings.TrimSpace(name), "\\", "/"))
	if name == "." || name == "/" {
		return "upload"
	}
	if len(name) > 200 {
		name = name[len(name)-200:]
	}
	return name
}

func writeLimited(dst string, r io.Reader, maxBytes int64) error {
	f, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	n, err := io.Copy(f, io.LimitReader(r, maxBytes+1))
	if err != nil {
		return fmt.Errorf("读取恢复包失败：%w", err)
	}
	if n > maxBytes {
		return ErrTooLarge
	}
	if n == 0 {
		return errors.New("恢复包为空")
	}
	return nil
}

func extractTarGz(dst string, r io.Reader, maxBytes int64) (int64, error) {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return 0, fmt.Errorf("不是有效的 .tar.gz 文件：%w", err)
	}
	defer gz.Close()
	tr := tar.NewReader(gz)

	var total int64
	entries := 0
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return total, fmt.Errorf("读取归档失败：%w", err)
		}
		entries++
		if entries > maxEntries {
			return total, ErrTooLarge
		}
		name := strings.ReplaceAll(hdr.Name, "\\", "/")
		if strings.HasPrefix(name, "/") || hasParent(name) {
			return total, ErrInvalidArchive
		}
		clean := path.Clean(name)
		if clean == "." || clean == "" {
			continue
		}
		clean = strings.TrimPrefix(clean, "./")
		if !allowedPath(clean) {
			return total, fmt.Errorf("%w：%s", ErrInvalidArchive, clean)
		}
		target := filepath.Join(dst, filepath.FromSlash(clean))
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o700); err != nil {
				return total, err
			}
		case tar.TypeReg, tar.TypeRegA:
			if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
				return total, err
			}
			f, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
			if err != nil {
				return total, err
			}
			n, copyErr := io.Copy(f, io.LimitReader(tr, maxBytes-total+1))
			closeErr := f.Close()
			total += n
			if copyErr != nil {
				return total, copyErr
			}
			if closeErr != nil {
				return total, closeErr
			}
			if total > maxBytes {
				return total, ErrTooLarge
			}
		default:
			return total, fmt.Errorf("%w：不支持的条目类型 %s", ErrInvalidArchive, clean)
		}
	}
	return total, nil
}

func hasParent(name string) bool {
	for _, part := range strings.Split(name, "/") {
		if part == ".." {
			return true
		}
	}
	return false
}

func allowedPath(name string) bool {
	if name == "meta.db" {
		return true
	}
	for _, dir := range []string{"objects", "uploads"} {
		if name == dir || strings.HasPrefix(name, dir+"/") {
			return true
		}
	}
	return false
}
