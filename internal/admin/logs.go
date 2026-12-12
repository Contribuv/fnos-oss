package admin

import (
	"mime"
	"net/http"
	"time"

	servicelogs "fnososs/internal/logs"
)

// handleDownloadLogs streams the runtime log kept on the data volume. The
// feedback page links here so a user can attach the log to a report without
// shell access to the NAS.
func (a *Admin) handleDownloadLogs(w http.ResponseWriter, r *http.Request) {
	data, err := servicelogs.Read(a.Cfg.DataDir)
	if err != nil {
		writeErr(w, err)
		return
	}
	if len(data) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "暂无运行日志。"})
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{
		"filename": "fnos-oss-logs-" + time.Now().Format("20060102-150405") + ".log",
	}))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = w.Write(data)
}
