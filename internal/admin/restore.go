package admin

import (
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"fnososs/internal/restore"
)

// handleRestoreUpload accepts a metadata snapshot (.db) or a full backup
// (.tar.gz), validates it and stages it for the next process start. The server
// keeps running; nothing is replaced until the application restarts.
func (a *Admin) handleRestoreUpload(w http.ResponseWriter, r *http.Request) {
	scope := strings.TrimSpace(r.URL.Query().Get("scope"))
	if scope != restore.MetaScope && scope != restore.FullScope {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "scope 只能是 meta 或 full。"})
		return
	}

	reader, err := r.MultipartReader()
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请使用 multipart/form-data 上传恢复包。"})
		return
	}

	var filePart io.Reader
	var source string
	for {
		part, err := reader.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "读取上传内容失败。"})
			return
		}
		if part.FormName() == "file" {
			filePart = part
			source = part.FileName()
			break
		}
		_ = part.Close()
	}
	if filePart == nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请选择要恢复的备份文件。"})
		return
	}

	var pending restore.Pending
	if scope == restore.MetaScope {
		pending, err = restore.StageMeta(a.Store.DataDir(), source, filePart)
	} else {
		pending, err = restore.StageFull(a.Store.DataDir(), source, filePart)
	}
	if err != nil {
		switch {
		case errors.Is(err, restore.ErrPendingExists):
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error()})
		case errors.Is(err, restore.ErrTooLarge):
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": err.Error()})
		case errors.Is(err, restore.ErrInvalidArchive):
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		default:
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		}
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"pending":          pending,
		"restartAvailable": restartAvailable(),
	})
}

func (a *Admin) handleRestoreStatus(w http.ResponseWriter, r *http.Request) {
	pending, err := restore.Status(a.Store.DataDir())
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"pending":          nil,
			"error":            err.Error(),
			"restartAvailable": restartAvailable(),
		})
		return
	}
	last, _ := restore.Last(a.Store.DataDir())
	writeJSON(w, http.StatusOK, map[string]any{
		"pending":          pending,
		"last":             last,
		"restartAvailable": restartAvailable(),
	})
}

func (a *Admin) handleRestoreDiscard(w http.ResponseWriter, r *http.Request) {
	if err := restore.Discard(a.Store.DataDir()); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// handleRestart asks the fnOS lifecycle script to stop and start the service,
// so a staged restore takes effect. In development (no TRIM_APPDEST) the
// console reports that a manual restart is required.
func (a *Admin) handleRestart(w http.ResponseWriter, r *http.Request) {
	script, ok := restartScript()
	if !ok {
		writeJSON(w, http.StatusNotImplemented, map[string]any{
			"error": "当前环境无法自动重启，请手动停止并重新启动应用。",
			"code":  "restart_unavailable",
		})
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"ok": true, "restarting": true})
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	// Let the response reach the gateway before the lifecycle script stops us.
	time.AfterFunc(800*time.Millisecond, func() {
		cmd := exec.Command("bash", script, "restart")
		cmd.Dir = filepath.Dir(filepath.Dir(script))
		if logPath := strings.TrimSpace(os.Getenv("TRIM_PKGVAR")); logPath != "" {
			if f, err := os.OpenFile(filepath.Join(logPath, "app.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644); err == nil {
				cmd.Stdout, cmd.Stderr = f, f
				defer f.Close()
			}
		}
		_ = cmd.Start()
	})
}

func restartScript() (string, bool) {
	dest := strings.TrimSpace(os.Getenv("TRIM_APPDEST"))
	if dest == "" {
		return "", false
	}
	p := filepath.Join(dest, "cmd", "main")
	st, err := os.Stat(p)
	if err != nil || st.IsDir() {
		return "", false
	}
	return p, true
}

func restartAvailable() bool {
	_, ok := restartScript()
	return ok
}
