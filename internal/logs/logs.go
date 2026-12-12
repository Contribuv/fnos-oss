// Package logs keeps a size-capped copy of the service log on the data volume
// so the admin console can offer it for download without shell access to the
// NAS. The console script already redirects stderr to app.log; this file is the
// app-owned view that survives a restart and can be downloaded over HTTP.
package logs

import (
	"bytes"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
)

const (
	// FileName is the active log file below the data directory.
	FileName = "oss.log"
	// maxBytes caps the active file. One previous file is kept as oss.log.1,
	// so the download stays bounded at roughly twice this size.
	maxBytes = 5 << 20
	// maxReadFile bounds a single file read for the console download.
	maxReadFile = maxBytes + 1<<20
)

// Path returns the active log file location for a data directory.
func Path(dataDir string) string {
	return filepath.Join(dataDir, "logs", FileName)
}

// Writer appends to the active log file and rotates once it grows past
// maxBytes, keeping the previous file for the console download.
type Writer struct {
	mu   sync.Mutex
	path string
	max  int64
	file *os.File
	size int64
}

// Open prepares the log directory and opens the active file for appending.
func Open(dataDir string) (*Writer, error) {
	return openLimited(dataDir, maxBytes)
}

func openLimited(dataDir string, limit int64) (*Writer, error) {
	p := Path(dataDir)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	return &Writer{path: p, max: limit, file: f, size: info.Size()}, nil
}

func (w *Writer) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return 0, os.ErrClosed
	}
	// Rotate before the write so the active file never exceeds the cap. A
	// single record larger than the cap still goes through; rotating again
	// would only drop it.
	if w.size > 0 && w.size+int64(len(p)) > w.max {
		w.rotate()
		if w.file == nil {
			return 0, os.ErrClosed
		}
	}
	n, err := w.file.Write(p)
	w.size += int64(n)
	return n, err
}

// rotate moves the active file aside and starts a fresh one. Failures leave
// the writer closed; logging to stderr keeps working either way.
func (w *Writer) rotate() {
	_ = w.file.Close()
	old := w.path + ".1"
	_ = os.Remove(old)
	if err := os.Rename(w.path, old); err != nil {
		// Rename can fail across some filesystems; truncate instead so the
		// console still gets recent lines.
		f, err := os.OpenFile(w.path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			w.file = nil
			return
		}
		w.file, w.size = f, 0
		return
	}
	f, err := os.OpenFile(w.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		w.file = nil
		return
	}
	w.file, w.size = f, 0
}

// Close releases the active file.
func (w *Writer) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return nil
	}
	err := w.file.Close()
	w.file = nil
	return err
}

// Read returns the rotated file followed by the active file, oldest first. A
// missing file is not an error: a fresh install has not written anything yet.
func Read(dataDir string) ([]byte, error) {
	p := Path(dataDir)
	var buf bytes.Buffer
	for _, name := range []string{p + ".1", p} {
		if err := appendFile(&buf, name); err != nil {
			return nil, err
		}
	}
	return buf.Bytes(), nil
}

func appendFile(buf *bytes.Buffer, name string) error {
	f, err := os.Open(name)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	defer f.Close()
	if info, err := f.Stat(); err == nil && info.Size() > maxReadFile {
		if _, err := f.Seek(info.Size()-maxReadFile, io.SeekStart); err != nil {
			return err
		}
	}
	_, err = io.Copy(buf, f)
	return err
}
