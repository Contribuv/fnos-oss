package store

import (
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

// ErrRootPathUnauthorized rejects a folder that is not below one of the roots
// granted to the app. It is separate from ErrInvalidRootPath so callers can
// tell the user to grant the folder in fnOS instead of reporting a bad path.
var ErrRootPathUnauthorized = errors.New("root path is not authorized for this app")

// Only real storage volumes are accepted. The fnOS folder picker returns paths
// such as /vol3/liuhao/documents; values like /tmp, /etc or a path pretending to
// be a volume (/volume-fake) must never become a bucket root.
var volumePathRe = regexp.MustCompile(`^/vol[0-9]+(/|$)`)

// AccessibleRootsFromEnv returns the folders granted through fnOS
// "应用设置 → 可访问文件". Multiple paths are separated by a colon.
func AccessibleRootsFromEnv() []string {
	raw := strings.TrimSpace(os.Getenv("TRIM_DATA_ACCESSIBLE_PATHS"))
	if raw == "" {
		return nil
	}
	return FilterVolumeRoots(strings.Split(raw, ":"))
}

// FilterVolumeRoots keeps absolute paths under /volN and drops everything else.
// fnOS paths always use forward slashes, even when the app is built on Windows,
// so they are cleaned with path.Clean rather than filepath.Clean.
func FilterVolumeRoots(paths []string) []string {
	out := make([]string, 0, len(paths))
	for _, p := range paths {
		p = strings.TrimSpace(p)
		if p == "" || strings.ContainsRune(p, 0) {
			continue
		}
		p = path.Clean(p)
		if volumePathRe.MatchString(filepath.ToSlash(p)) {
			out = append(out, p)
		}
	}
	return out
}

// SetAllowedRoots replaces the folders the app may use as bucket roots. Paths
// are resolved through symlinks so a link cannot later be redirected outside an
// authorised folder. Missing folders are ignored.
func (s *Store) SetAllowedRoots(paths []string) {
	roots := make([]string, 0, len(paths))
	seen := make(map[string]bool, len(paths))
	for _, p := range paths {
		p = strings.TrimSpace(p)
		if p == "" || strings.ContainsRune(p, 0) || !filepath.IsAbs(p) {
			continue
		}
		real, err := filepath.EvalSymlinks(filepath.Clean(p))
		if err != nil {
			continue
		}
		// A path advertised as a /vol* volume must not resolve to /tmp, /etc or
		// another system location through a symlink. Test and development roots
		// outside /vol are not subject to this check.
		if volumePathRe.MatchString(filepath.ToSlash(p)) && !volumePathRe.MatchString(filepath.ToSlash(real)) {
			continue
		}
		fi, err := os.Stat(real)
		if err != nil || !fi.IsDir() {
			continue
		}
		if !seen[real] {
			seen[real] = true
			roots = append(roots, real)
		}
	}
	s.rootMu.Lock()
	s.allowedRoots = roots
	s.rootMu.Unlock()
}

// AllowedRoots returns a copy of the currently authorised folders.
func (s *Store) AllowedRoots() []string {
	s.rootMu.RLock()
	defer s.rootMu.RUnlock()
	return append([]string(nil), s.allowedRoots...)
}

// authorizedRoot resolves root and verifies that the real target is still
// inside an authorised folder. It is called before every filesystem access so
// replacing a bound folder with a symlink cannot escape the sandbox.
func (s *Store) authorizedRoot(root string) (string, error) {
	root = strings.TrimSpace(root)
	if root == "" {
		return "", nil
	}
	abs, err := filepath.Abs(root)
	if err != nil {
		return "", ErrRootPathUnauthorized
	}
	real, err := filepath.EvalSymlinks(filepath.Clean(abs))
	if err != nil {
		return "", ErrRootPathUnauthorized
	}
	fi, err := os.Stat(real)
	if err != nil || !fi.IsDir() {
		return "", ErrRootPathUnauthorized
	}
	s.rootMu.RLock()
	allowed := s.allowedRoots
	s.rootMu.RUnlock()
	for _, base := range allowed {
		if withinRoot(real, base) {
			return real, nil
		}
	}
	return "", fmt.Errorf("%w: %s", ErrRootPathUnauthorized, root)
}

func withinRoot(p, root string) bool {
	rel, err := filepath.Rel(root, p)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator)))
}

// securePath verifies that every existing component between root and target is
// a real directory (or the final file), never a symlink. Missing components are
// allowed; callers create them with mkdirAllSecure when writing.
func securePath(root, target string) error {
	rel, err := filepath.Rel(root, target)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return ErrInvalidKey
	}
	if rel == "." {
		return nil
	}
	cur := root
	for _, seg := range strings.Split(rel, string(os.PathSeparator)) {
		if seg == "" || seg == "." || seg == ".." {
			return ErrInvalidKey
		}
		cur = filepath.Join(cur, seg)
		fi, err := os.Lstat(cur)
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			return err
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			return ErrInvalidKey
		}
		if cur != target && !fi.IsDir() {
			return ErrKeyConflict
		}
	}
	return nil
}

// mkdirAllSecure creates the missing directories below root without following
// an existing symlink. os.MkdirAll would happily traverse one.
func mkdirAllSecure(root, dir string) error {
	rel, err := filepath.Rel(root, dir)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return ErrInvalidKey
	}
	if rel == "." {
		return nil
	}
	cur := root
	for _, seg := range strings.Split(rel, string(os.PathSeparator)) {
		if seg == "" || seg == "." || seg == ".." {
			return ErrInvalidKey
		}
		cur = filepath.Join(cur, seg)
		fi, err := os.Lstat(cur)
		if err == nil {
			if fi.Mode()&os.ModeSymlink != 0 {
				return ErrInvalidKey
			}
			if !fi.IsDir() {
				return ErrKeyConflict
			}
			continue
		}
		if !os.IsNotExist(err) {
			return err
		}
		if err := os.Mkdir(cur, 0o755); err != nil {
			if !os.IsExist(err) {
				return err
			}
			// A concurrent actor may have replaced the path with a symlink
			// between Lstat and Mkdir; re-check before descending into it.
			fi, lerr := os.Lstat(cur)
			if lerr != nil {
				return lerr
			}
			if fi.Mode()&os.ModeSymlink != 0 {
				return ErrInvalidKey
			}
			if !fi.IsDir() {
				return ErrKeyConflict
			}
		}
	}
	return nil
}

// secureObjectPath maps an object key to the real bucket directory and rejects
// keys that would pass through a symlink.
func secureObjectPath(root, key string) (string, error) {
	full, err := fsObjectPath(root, key)
	if err != nil {
		return "", err
	}
	if err := securePath(root, full); err != nil {
		return "", err
	}
	return full, nil
}
