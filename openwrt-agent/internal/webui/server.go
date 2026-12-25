package webui

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/mossad0865/MossadNetApp/openwrt-agent/internal/agent"
	"github.com/mossad0865/MossadNetApp/openwrt-agent/internal/config"
)

type Server struct {
	store  *config.Store
	runner *agent.Runner
}

func NewServer(store *config.Store, runner *agent.Runner) *Server {
	return &Server{store: store, runner: runner}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/", s.handleIndex)
	mux.HandleFunc("/api/status", s.handleStatus)
	mux.HandleFunc("/api/config", s.handleConfig)
	mux.HandleFunc("/api/test", s.handleTest)
	mux.HandleFunc("/api/pull-cloud-vault", s.handlePullCloudVault)
	mux.HandleFunc("/api/sync-now", s.handleSyncNow)
	mux.HandleFunc("/api/toggle-pause", s.handleTogglePause)
	mux.HandleFunc("/api/test-telegram", s.handleTestTelegram)
	mux.HandleFunc("/api/self-update", s.handleSelfUpdate)
	return s.securityMiddleware(mux)
}

var tailscaleCGNAT = mustParseCIDR("100.64.0.0/10")

func mustParseCIDR(s string) *net.IPNet {
	_, n, err := net.ParseCIDR(s)
	if err != nil {
		panic(err)
	}
	return n
}

func isAllowedLANOrTailscale(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	// Strip IPv6 zone suffix (e.g. fe80::1%br-lan)
	if idx := strings.IndexByte(host, '%'); idx > 0 {
		host = host[:idx]
	}
	ip := net.ParseIP(strings.TrimSpace(host))
	if ip == nil {
		return false
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() {
		return true
	}
	if ip4 := ip.To4(); ip4 != nil && tailscaleCGNAT.Contains(ip4) {
		return true
	}
	return false
}

func isSameOriginMutation(r *http.Request) bool {
	if r.Method == http.MethodGet || r.Method == http.MethodHead || r.Method == http.MethodOptions {
		return true
	}
	if sfs := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); sfs == "cross-site" {
		return false
	}
	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
		if strings.EqualFold(origin, "null") {
			return false
		}
		u, err := url.Parse(origin)
		if err != nil || u.Host == "" || !strings.EqualFold(u.Host, r.Host) {
			return false
		}
		return true
	}
	if ref := strings.TrimSpace(r.Header.Get("Referer")); ref != "" {
		u, err := url.Parse(ref)
		if err != nil || u.Host == "" || !strings.EqualFold(u.Host, r.Host) {
			return false
		}
	}
	return true
}

func (s *Server) securityMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !isAllowedLANOrTailscale(r.RemoteAddr) {
			http.Error(w, "Forbidden: LAN or Tailscale access only", http.StatusForbidden)
			return
		}
		if !isSameOriginMutation(r) {
			http.Error(w, "Forbidden: Cross-origin request rejected", http.StatusForbidden)
			return
		}
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")

		cfg := s.store.Get()
		if cfg.WebPassword != "" {
			_, pass, ok := r.BasicAuth()
			if !ok || subtle.ConstantTimeCompare([]byte(pass), []byte(cfg.WebPassword)) != 1 {
				w.Header().Set("WWW-Authenticate", `Basic realm="MossadNet OpenWrt Server"`)
				http.Error(w, "يرجى إدخال كلمة مرور لوحة الأكسس", http.StatusUnauthorized)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *Server) handleIndex(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write([]byte(indexHTML))
}

func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.runner.Snapshot())
}

func (s *Server) handleConfig(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		cfg := s.store.Get()
		writeJSON(w, http.StatusOK, map[string]any{
			"agentId":             cfg.AgentID,
			"mikrotikHost":        cfg.MikrotikHost,
			"mikrotikPort":        cfg.MikrotikPort,
			"mikrotikTls":         cfg.MikrotikTLS,
			"mikrotikInsecureTls": cfg.MikrotikInsecureTLS,
			"mikrotikUsername":    cfg.MikrotikUsername,
			"hasMikrotikPassword": cfg.MikrotikPassword != "",
			"usermanVersion":      cfg.UserManVersion,
			"authMode":            cfg.AuthMode,
			"adminEmail":          cfg.AdminEmail,
			"hasAdminPassword":    cfg.AdminPassword != "",
			"hasServiceAccount":   cfg.ServiceAccountJSON != "",
			"hasTelegramToken":    cfg.TelegramBotToken != "",
			"telegramChatId":      cfg.TelegramChatID,
			"dailyBackupEnabled":  cfg.DailyBackupEnabled,
			"portalSyncMinutes":   cfg.PortalSyncMinutes,
			"refreshPollSec":      cfg.RefreshPollSec,
			"hasWebPassword":      cfg.WebPassword != "",
		})

	case http.MethodPost:
		var req struct {
			MikrotikHost       *string `json:"mikrotikHost"`
			MikrotikPort       int     `json:"mikrotikPort"`
			MikrotikTLS        *bool   `json:"mikrotikTls"`
			MikrotikUsername   string  `json:"mikrotikUsername"`
			MikrotikPassword   string  `json:"mikrotikPassword"`
			UserManVersion     string  `json:"usermanVersion"`
			AuthMode           string  `json:"authMode"`
			AdminEmail         string  `json:"adminEmail"`
			AdminPassword      string  `json:"adminPassword"`
			ServiceAccountJSON string  `json:"serviceAccountJson"`
			TelegramBotToken   string  `json:"telegramBotToken"`
			TelegramChatID     *string `json:"telegramChatId"`
			DailyBackupEnabled *bool   `json:"dailyBackupEnabled"`
			PortalSyncMinutes  int     `json:"portalSyncMinutes"`
			RefreshPollSec     int     `json:"refreshPollSec"`
			WebPassword        string  `json:"webPassword"`
			ClearWebPassword   bool    `json:"clearWebPassword"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256*1024)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "بيانات غير صالحة"})
			return
		}
		_, err := s.store.Update(func(c *config.Config) {
			if req.MikrotikHost != nil {
				c.MikrotikHost = strings.TrimSpace(*req.MikrotikHost)
			}
			if req.MikrotikPort > 0 {
				c.MikrotikPort = req.MikrotikPort
			}
			if req.MikrotikTLS != nil {
				c.MikrotikTLS = *req.MikrotikTLS
			}
			if strings.TrimSpace(req.MikrotikUsername) != "" {
				c.MikrotikUsername = strings.TrimSpace(req.MikrotikUsername)
			}
			if req.MikrotikPassword != "" {
				c.MikrotikPassword = req.MikrotikPassword
			}
			if req.UserManVersion != "" {
				c.UserManVersion = req.UserManVersion
			}
			if req.AuthMode == "service_account" || req.AuthMode == "admin_login" {
				c.AuthMode = req.AuthMode
			}
			if strings.TrimSpace(req.AdminEmail) != "" {
				if !strings.EqualFold(strings.TrimSpace(req.AdminEmail), c.AdminEmail) {
					c.RefreshToken = ""
				}
				c.AdminEmail = strings.TrimSpace(req.AdminEmail)
			}
			if req.AdminPassword != "" {
				c.AdminPassword = req.AdminPassword
				c.RefreshToken = ""
			}
			if strings.TrimSpace(req.ServiceAccountJSON) != "" {
				c.ServiceAccountJSON = strings.TrimSpace(req.ServiceAccountJSON)
			}
			if req.TelegramBotToken != "" {
				c.TelegramBotToken = strings.TrimSpace(req.TelegramBotToken)
			}
			if req.TelegramChatID != nil {
				c.TelegramChatID = strings.TrimSpace(*req.TelegramChatID)
			}
			if req.DailyBackupEnabled != nil {
				c.DailyBackupEnabled = *req.DailyBackupEnabled
			}
			if req.PortalSyncMinutes >= 5 {
				c.PortalSyncMinutes = req.PortalSyncMinutes
			}
			if req.RefreshPollSec >= 5 && req.RefreshPollSec <= 120 {
				c.RefreshPollSec = req.RefreshPollSec
			}
			if req.ClearWebPassword {
				c.WebPassword = ""
			} else if req.WebPassword != "" {
				c.WebPassword = req.WebPassword
			}
		})
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		s.runner.Logf("info", "تم حفظ الإعدادات بنجاح في /etc/mossadnet/config.json")
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		mkMsg, fbMsg, testErr := s.runner.TestConnections(ctx)
		if testErr != nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":      true,
				"warning": testErr.Error(),
				"mkMsg":   mkMsg,
				"fbMsg":   fbMsg,
			})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":    true,
			"mkMsg": mkMsg,
			"fbMsg": fbMsg,
		})

	default:
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
	}
}

func (s *Server) handleTest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 18*time.Second)
	defer cancel()
	mkMsg, fbMsg, err := s.runner.TestConnections(ctx)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error(), "mkMsg": mkMsg, "fbMsg": fbMsg})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "mkMsg": mkMsg, "fbMsg": fbMsg})
}

func (s *Server) handlePullCloudVault(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}
	// Allow optional inline adminEmail/adminPassword before pulling
	var req struct {
		AdminEmail    string `json:"adminEmail"`
		AdminPassword string `json:"adminPassword"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&req)
	if strings.TrimSpace(req.AdminEmail) != "" || req.AdminPassword != "" {
		_, _ = s.store.Update(func(c *config.Config) {
			if strings.TrimSpace(req.AdminEmail) != "" {
				c.AdminEmail = strings.TrimSpace(req.AdminEmail)
			}
			if req.AdminPassword != "" {
				c.AdminPassword = req.AdminPassword
				c.RefreshToken = ""
			}
		})
	}

	ctx, cancel := context.WithTimeout(r.Context(), 18*time.Second)
	defer cancel()
	updated, err := s.runner.PullMikrotikFromCloudVault(ctx)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	mkMsg, fbMsg, testErr := s.runner.TestConnections(ctx)
	resp := map[string]any{
		"ok":               true,
		"mikrotikHost":     updated.MikrotikHost,
		"mikrotikPort":     updated.MikrotikPort,
		"mikrotikUsername": updated.MikrotikUsername,
		"mikrotikTls":      updated.MikrotikTLS,
		"usermanVersion":   updated.UserManVersion,
		"mkMsg":            mkMsg,
		"fbMsg":            fbMsg,
	}
	if testErr != nil {
		resp["warning"] = testErr.Error()
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleSyncNow(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	count, err := s.runner.SyncPortalProfilesNow(ctx, false)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "synced": count})
}

func (s *Server) handleTogglePause(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}
	updated, err := s.store.Update(func(c *config.Config) {
		c.Paused = !c.Paused
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if updated.Paused {
		s.runner.Logf("warn", "تم إيقاف المزامنة مؤقتاً من لوحة الويب")
	} else {
		s.runner.Logf("ok", "تم استئناف المزامنة التلقائية 24/7")
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "paused": updated.Paused})
}

func (s *Server) handleTestTelegram(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err := s.runner.SendTelegramTest(ctx); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	s.runner.Logf("ok", "تم إرسال رسالة اختبار التليجرام بنجاح")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

var githubMirrorPrefixes = []string{
	"",
	"https://gh-proxy.com/",
	"https://ghfast.top/",
	"https://mirror.ghproxy.com/",
	"https://ghproxy.net/",
}

func fetchGitHubWithFallback(
	ctx context.Context,
	client *http.Client,
	rawURL string,
	preferredMirror string,
	prefixes []string,
	maxBytes int64,
) ([]byte, string, error) {
	if len(prefixes) == 0 {
		prefixes = githubMirrorPrefixes
	}
	candidates := make([]string, 0, len(prefixes)+1)
	seen := make(map[string]bool)
	addCandidate := func(p string) {
		p = strings.TrimSpace(p)
		if p != "" && !strings.HasSuffix(p, "/") {
			p += "/"
		}
		if !seen[p] {
			seen[p] = true
			candidates = append(candidates, p)
		}
	}
	if strings.TrimSpace(preferredMirror) != "" {
		addCandidate(preferredMirror)
	}
	for _, p := range prefixes {
		addCandidate(p)
	}

	var lastErr error
	for _, prefix := range candidates {
		targetURL := prefix + rawURL
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
		if err != nil {
			lastErr = err
			continue
		}
		req.Header.Set("User-Agent", "MossadNet-OpenWrt-Updater/1.0")
		resp, err := client.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
		_ = resp.Body.Close()
		if readErr != nil {
			lastErr = readErr
			continue
		}
		if resp.StatusCode != http.StatusOK || len(body) == 0 || int64(len(body)) > maxBytes {
			lastErr = fmt.Errorf("HTTP %d from %s", resp.StatusCode, targetURL)
			continue
		}
		lowerHead := strings.ToLower(string(body[:min(len(body), 96)]))
		if strings.Contains(lowerHead, "<!doctype html") || strings.Contains(lowerHead, "<html") {
			lastErr = fmt.Errorf("unexpected HTML response from %s", targetURL)
			continue
		}
		return body, prefix, nil
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("no mirror candidates available")
	}
	return nil, "", lastErr
}

func verifyInstallScriptSHA256(scriptData, sumsData []byte) error {
	expected := ""
	for _, line := range strings.Split(string(sumsData), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 2 && (fields[1] == "install-openwrt.sh" || fields[1] == "./install-openwrt.sh") {
			if len(fields[0]) == 64 {
				expected = strings.ToLower(fields[0])
				break
			}
		}
	}
	if expected == "" {
		return nil
	}
	sum := sha256.Sum256(scriptData)
	got := hex.EncodeToString(sum[:])
	if subtle.ConstantTimeCompare([]byte(expected), []byte(got)) != 1 {
		return fmt.Errorf("SHA-256 mismatch for install-openwrt.sh (expected %s, got %s)", expected, got)
	}
	return nil
}

func (s *Server) handleSelfUpdate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}
	s.runner.Logf("info", "جاري تحميل أحدث إصدار (مع التحويل التلقائي للميرور عند حجب GitHub)...")
	go func() {
		time.Sleep(400 * time.Millisecond)
		scriptURL := "https://github.com/mossad0865/MossadNetApp/releases/latest/download/install-openwrt.sh"
		sumsURL := "https://github.com/mossad0865/MossadNetApp/releases/latest/download/SHA256SUMS-openwrt.txt"

		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		httpClient := &http.Client{Timeout: 18 * time.Second}

		scriptData, usedMirror, err := fetchGitHubWithFallback(ctx, httpClient, scriptURL, "", githubMirrorPrefixes, 256*1024)
		if err != nil {
			s.runner.Logf("err", "فشل تحميل سكريبت التحديث من GitHub والميرور: %v", err)
			return
		}
		if !strings.HasPrefix(string(scriptData), "#!/bin/sh") {
			s.runner.Logf("err", "تم رفض ملف التحديث لأنه ليس سكريبت OpenWrt صالحاً")
			return
		}

		if sumsData, _, sumErr := fetchGitHubWithFallback(ctx, httpClient, sumsURL, usedMirror, githubMirrorPrefixes, 64*1024); sumErr == nil {
			if vErr := verifyInstallScriptSHA256(scriptData, sumsData); vErr != nil {
				s.runner.Logf("err", "فشل التحقق من بصمة SHA-256 لسكريبت التحديث — تم الإلغاء للأمان: %v", vErr)
				return
			}
			s.runner.Logf("ok", "تم التحقق من بصمة SHA-256 لسكريبت التحديث بنجاح")
		}

		if usedMirror == "" {
			s.runner.Logf("info", "تم سحب التحديث مباشرة من GitHub — جاري التثبيت وإعادة التشغيل...")
		} else {
			s.runner.Logf("info", "تم سحب التحديث تلقائياً عبر الميرور (%s) — جاري التثبيت وإعادة التشغيل...", usedMirror)
		}

		const tmpScript = "/tmp/mossad-update.sh"
		if err := os.WriteFile(tmpScript, scriptData, 0o700); err != nil {
			s.runner.Logf("err", "تعذر حفظ سكريبت التحديث المؤقت: %v", err)
			return
		}
		cmd := exec.Command("/bin/sh", "-c", "sh /tmp/mossad-update.sh >/tmp/mossad-update.log 2>&1")
		env := os.Environ()
		if usedMirror != "" {
			env = append(env, "MOSSAD_MIRROR="+usedMirror)
		}
		cmd.Env = env
		if runErr := cmd.Run(); runErr != nil {
			s.runner.Logf("err", "تعذر إكمال التحديث (راجع /tmp/mossad-update.log): %v", runErr)
		}
	}()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

const indexHTML = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>مساعد نت — سيرفر OpenWrt 24/7</title>
<style>
  :root {
    --bg: #0b1120;
    --card: #131c31;
    --border: #1e2d4a;
    --text: #f1f5f9;
    --muted: #94a3b8;
    --accent: #10b981;
    --accent2: #3b82f6;
    --warn: #f59e0b;
    --err: #ef4444;
  }
  * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Tahoma, sans-serif; }
  body { margin: 0; background: var(--bg); color: var(--text); padding: 14px; line-height: 1.5; }
  .wrap { max-width: 820px; margin: 0 auto; }
  .hdr { background: linear-gradient(135deg, #0f172a, #172554); border: 1px solid var(--border); border-radius: 16px; padding: 16px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; }
  .hdr h1 { margin: 0; font-size: 1.15rem; color: #38bdf8; }
  .hdr p { margin: 4px 0 0; font-size: 0.82rem; color: var(--muted); }
  .badge { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: 0.78rem; font-weight: 700; }
  .b-ok { background: rgba(16,185,129,0.16); color: #34d399; border: 1px solid rgba(16,185,129,0.35); }
  .b-err { background: rgba(239,68,68,0.16); color: #f87171; border: 1px solid rgba(239,68,68,0.35); }
  .b-warn { background: rgba(245,158,11,0.16); color: #fbbf24; border: 1px solid rgba(245,158,11,0.35); }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; margin-bottom: 14px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 14px; margin-bottom: 14px; }
  .card h2 { margin: 0 0 10px; font-size: 0.98rem; color: #e2e8f0; display: flex; justify-content: space-between; align-items: center; }
  .stat { font-size: 0.84rem; color: var(--muted); margin: 4px 0; }
  .stat b { color: var(--text); }
  label { display: block; font-size: 0.82rem; color: #cbd5e1; margin: 10px 0 4px; font-weight: 600; }
  input, select { width: 100%; padding: 10px 12px; border-radius: 10px; border: 1px solid #293b5f; background: #090f1d; color: var(--text); font-size: 0.92rem; }
  input:focus, select:focus { outline: none; border-color: #38bdf8; }
  .row2 { display: grid; grid-template-columns: 2fr 1fr; gap: 10px; }
  .btns { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  button { cursor: pointer; border: none; border-radius: 10px; padding: 10px 14px; font-weight: 700; font-size: 0.86rem; transition: opacity 0.15s; }
  button:disabled { opacity: 0.5; cursor: wait; }
  .btn-primary { background: var(--accent); color: #042f2e; flex: 1; min-width: 170px; }
  .btn-blue { background: var(--accent2); color: #fff; }
  .btn-dark { background: #1e293b; color: #e2e8f0; border: 1px solid #334155; }
  .toast { padding: 11px 14px; border-radius: 11px; margin-bottom: 14px; font-size: 0.86rem; display: none; }
  .t-ok { display: block; background: rgba(16,185,129,0.15); border: 1px solid #10b981; color: #6ee7b7; }
  .t-err { display: block; background: rgba(239,68,68,0.15); border: 1px solid #ef4444; color: #fca5a5; }
  .logs { background: #070b14; border: 1px solid #1e293b; border-radius: 10px; padding: 10px; max-height: 220px; overflow-y: auto; font-family: monospace; font-size: 0.78rem; }
  .log-line { padding: 3px 0; border-bottom: 1px solid rgba(255,255,255,0.04); }
  .l-ok { color: #34d399; } .l-err { color: #f87171; } .l-warn { color: #fbbf24; } .l-info { color: #93c5fd; }
  .chk { display: flex; align-items: center; gap: 8px; margin-top: 10px; font-size: 0.85rem; }
  .chk input { width: 18px; height: 18px; }
</style>
</head>
<body>
<div class="wrap">
  <div class="hdr">
    <div>
      <h1>🚀 مساعد نت — سيرفر OpenWrt الذكي (24/7)</h1>
      <p id="metaLine">يعمل مباشرة بجانب الميكروتيك و Tailscale بدون الحاجة لكمبيوتر</p>
    </div>
    <span id="runBadge" class="badge b-ok">جاري التحميل...</span>
  </div>

  <div id="toast" class="toast"></div>
  <div id="webPassWarn" class="toast" style="background:rgba(245,158,11,0.14);border:1px solid #f59e0b;color:#fde68a">
    ⚠️ تنبيه أمني: لوحة التحكم على منفذ 8099 غير محمية بكلمة مرور حالياً. يُنصح بتعيين كلمة مرور في القسم (3) لمنع أي جهاز على الشبكة المحلية من تعديل إعدادات السيرفر.
  </div>

  <div class="grid">
    <div class="card" style="margin-bottom:0">
      <h2><span>📡 راوتر الميكروتيك</span><span id="mkBadge" class="badge b-warn">فحص...</span></h2>
      <div class="stat">الهوية والموديل: <b id="mkName">—</b></div>
      <div class="stat">اليوزر مانجر: <b id="mkUm">—</b></div>
      <div class="stat">المشتركون: <b id="mkSubs">—</b></div>
      <div id="mkErr" class="stat" style="color:#f87171"></div>
    </div>

    <div class="card" style="margin-bottom:0">
      <h2><span>☁️ سحابة Firebase</span><span id="fbBadge" class="badge b-warn">فحص...</span></h2>
      <div class="stat">حساب الأدمن: <b id="fbMail">—</b></div>
      <div class="stat">تحديثات وتحكم العملاء: <b id="fbReplies">0</b></div>
      <div class="stat">الأجهزة المراقبة: <b id="fbDevs">0</b></div>
      <div id="fbErr" class="stat" style="color:#f87171"></div>
    </div>
  </div>

  <div class="card">
    <h2>⚡ إجراءات سريعة</h2>
    <div class="btns" style="margin-top:4px">
      <button class="btn-blue" onclick="syncNow(this)">🔄 مزامنة كل المشتركين الآن</button>
      <button class="btn-dark" onclick="testConn(this)">🔍 اختبار الاتصال</button>
      <button class="btn-dark" onclick="togglePause(this)" id="pauseBtn">⏸️ إيقاف مؤقت</button>
      <button class="btn-dark" onclick="testTg(this)">📨 اختبار تليجرام</button>
      <button class="btn-dark" onclick="selfUpdate(this)">⬆️ تحديث السيرفر لآخر إصدار</button>
    </div>
  </div>

  <div class="card">
    <h2>1️⃣ حساب مدير الشبكة (Firebase)</h2>
    <p class="stat">ادخل نفس البريد وكلمة المرور اللي بتفتح بيهم تطبيق الموبايل، واضغط الزر الأزرق لسحب بيانات الميكروتيك والأجهزة تلقائياً!</p>
    <label>البريد الإلكتروني للأدمن</label>
    <input type="email" id="adminEmail" placeholder="admin@example.com" dir="ltr" />
    <label>كلمة مرور حساب الأدمن <span id="adminPassSaved" style="color:#34d399;font-weight:400"></span></label>
    <input type="password" id="adminPassword" placeholder="اكتب كلمة المرور (أو اتركها فارغة للإبقاء على المحفوظة)" dir="ltr" />
    <div class="btns">
      <button class="btn-blue" onclick="pullFromCloud(this)">☁️ سحب بيانات الميكروتيك تلقائياً من حسابي</button>
    </div>
  </div>

  <div class="card">
    <h2>2️⃣ بيانات الاتصال بالميكروتيك المحلي</h2>
    <div class="row2">
      <div>
        <label>عنوان IP الميكروتيك</label>
        <input type="text" id="mikrotikHost" placeholder="192.168.88.1 أو 10.10.10.1" dir="ltr" />
      </div>
      <div>
        <label>منفذ API</label>
        <input type="number" id="mikrotikPort" value="8728" dir="ltr" />
      </div>
    </div>
    <div class="row2">
      <div>
        <label>اسم مستخدم الميكروتيك</label>
        <input type="text" id="mikrotikUsername" placeholder="admin" dir="ltr" />
      </div>
      <div>
        <label>إصدار User Manager</label>
        <select id="usermanVersion">
          <option value="auto">تلقائي (v7 / v6)</option>
          <option value="v7">RouterOS v7</option>
          <option value="v6">RouterOS v6</option>
        </select>
      </div>
    </div>
    <label>كلمة مرور الميكروتيك <span id="mkPassSaved" style="color:#34d399;font-weight:400"></span></label>
    <input type="password" id="mikrotikPassword" placeholder="كلمة مرور الميكروتيك (تُحفظ مشفرة الصلاحيات داخل الأكسس فقط)" dir="ltr" />
    <label class="chk"><input type="checkbox" id="mikrotikTls" /> استخدام اتصال API-SSL المشفر (منفذ 8729)</label>
  </div>

  <div class="card">
    <h2>3️⃣ تنبيهات التليجرام وحماية اللوحة (اختياري)</h2>
    <div class="row2">
      <div>
        <label>Telegram Bot Token <span id="tgSaved" style="color:#34d399;font-weight:400"></span></label>
        <input type="password" id="telegramBotToken" placeholder="123456:ABC-DEF..." dir="ltr" />
      </div>
      <div>
        <label>Telegram Chat ID</label>
        <input type="text" id="telegramChatId" placeholder="-100123456789" dir="ltr" />
      </div>
    </div>
    <label class="chk"><input type="checkbox" id="dailyBackupEnabled" checked /> إرسال نسخة احتياطية يومية تلقائياً إلى تليجرام الساعة 3 فجراً</label>
    <div class="row2" style="margin-top:8px">
      <div>
        <label>كلمة مرور حماية هذه الصفحة (اختياري) <span id="webPassSaved" style="color:#34d399;font-weight:400"></span></label>
        <input type="password" id="webPassword" placeholder="اتركها فارغة بدون قفل إضافي على الشبكة المحلية" dir="ltr" />
      </div>
      <div>
        <label>مزامنة العملاء الدورية (دقائق)</label>
        <select id="portalSyncMinutes">
          <option value="10">كل 10 دقائق</option>
          <option value="15" selected>كل 15 دقيقة (موصى به)</option>
          <option value="30">كل 30 دقيقة</option>
        </select>
      </div>
    </div>
    <div style="margin-top:8px">
      <label>فترة فحص طلبات التحديث الفوري وإيقاف الباقة (لتوفير كوتة Firebase)</label>
      <select id="refreshPollSec">
        <option value="15">كل 15 ثانية (سريع)</option>
        <option value="20" selected>كل 20 ثانية (موصى به وموفر للكوتة)</option>
        <option value="30">كل 30 ثانية (توفير أعلى)</option>
        <option value="60">كل 60 ثانية (أقصى توفير)</option>
      </select>
    </div>

    <div class="btns" style="margin-top:16px">
      <button class="btn-primary" onclick="saveAll(this)">💾 حفظ جميع الإعدادات واختبار الاتصال</button>
    </div>
  </div>

  <div class="card">
    <h2>📜 سجل العمليات المباشر (آخر الأحداث)</h2>
    <div id="logs" class="logs">جاري التحميل...</div>
  </div>
</div>

<script>
function showToast(ok, text) {
  const el = document.getElementById('toast');
  el.className = 'toast ' + (ok ? 't-ok' : 't-err');
  el.textContent = text;
}

async function loadConfig() {
  const r = await fetch('/api/config');
  const c = await r.json();
  document.getElementById('adminEmail').value = c.adminEmail || '';
  document.getElementById('mikrotikHost').value = c.mikrotikHost || '';
  document.getElementById('mikrotikPort').value = c.mikrotikPort || 8728;
  document.getElementById('mikrotikUsername').value = c.mikrotikUsername || 'admin';
  document.getElementById('usermanVersion').value = c.usermanVersion || 'auto';
  document.getElementById('mikrotikTls').checked = !!c.mikrotikTls;
  document.getElementById('telegramChatId').value = c.telegramChatId || '';
  document.getElementById('dailyBackupEnabled').checked = c.dailyBackupEnabled !== false;
  document.getElementById('portalSyncMinutes').value = String(c.portalSyncMinutes || 15);
  document.getElementById('refreshPollSec').value = String(c.refreshPollSec || 20);
  document.getElementById('adminPassSaved').textContent = c.hasAdminPassword ? '(محفوظة ✅)' : '';
  document.getElementById('mkPassSaved').textContent = c.hasMikrotikPassword ? '(محفوظة ✅)' : '';
  document.getElementById('tgSaved').textContent = c.hasTelegramToken ? '(محفوظ ✅)' : '';
  document.getElementById('webPassSaved').textContent = c.hasWebPassword ? '(مفعلة ✅)' : '';
  document.getElementById('webPassWarn').style.display = c.hasWebPassword ? 'none' : 'block';
}

async function refreshStatus() {
  try {
    const r = await fetch('/api/status');
    const s = await r.json();
    document.getElementById('metaLine').textContent =
      'الإصدار: v' + s.version + ' | المعرف: ' + s.agentId + ' | المعمارية: ' + s.arch + ' | الرام: ' + s.memoryAllocMb + ' MB';
    const rb = document.getElementById('runBadge');
    rb.className = 'badge ' + (s.paused ? 'b-warn' : 'b-ok');
    rb.textContent = s.paused ? '⏸️ متوقف مؤقتاً' : '🟢 يعمل 24/7';
    document.getElementById('pauseBtn').textContent = s.paused ? '▶️ استئناف العمل' : '⏸️ إيقاف مؤقت';

    const mkb = document.getElementById('mkBadge');
    mkb.className = 'badge ' + (s.mikrotikConnected ? 'b-ok' : (s.mikrotikConfigured ? 'b-err' : 'b-warn'));
    mkb.textContent = s.mikrotikConnected ? 'متصل ✅' : (s.mikrotikConfigured ? 'غير متصل' : 'بانتظار الإعداد');
    document.getElementById('mkName').textContent = s.mikrotikIdentity ? (s.mikrotikIdentity + ' (' + (s.mikrotikBoard || 'RouterOS ' + s.mikrotikRos) + ')') : '—';
    document.getElementById('mkUm').textContent = s.usermanVersion ? ('User Manager ' + s.usermanVersion + ' (ROS ' + s.mikrotikRos + ')') : '—';
    document.getElementById('mkSubs').textContent = s.subscribersTotal ? (s.subscribersTotal + ' مشترك (' + s.subscribersActive + ' نشط الآن)') : '—';
    document.getElementById('mkErr').textContent = s.mikrotikLastError || '';

    const fbb = document.getElementById('fbBadge');
    fbb.className = 'badge ' + (s.firebaseConnected ? 'b-ok' : (s.firebaseConfigured ? 'b-err' : 'b-warn'));
    fbb.textContent = s.firebaseConnected ? 'متصل ✅' : (s.firebaseConfigured ? 'خطأ دخول' : 'بانتظار الإعداد');
    document.getElementById('fbMail').textContent = s.firebaseEmail || '—';
    document.getElementById('fbReplies').textContent =
      s.instantRepliesCount + ' تحديث | ' + (s.controlActionsCount || 0) + ' إيقاف/تشغيل باقة | ' + s.commandsExecuted + ' أمر';
    document.getElementById('fbDevs').textContent = s.devicesMonitored + ' جهاز (' + s.devicesUp + ' متصل / ' + s.devicesDown + ' مقطوع)';
    document.getElementById('fbErr').textContent = s.firebaseLastError || '';

    const logsEl = document.getElementById('logs');
    if (s.logs && s.logs.length) {
      logsEl.innerHTML = s.logs.slice().reverse().map(l => {
        const cls = l.level === 'ok' ? 'l-ok' : l.level === 'err' ? 'l-err' : l.level === 'warn' ? 'l-warn' : 'l-info';
        const d = document.createElement('div');
        d.textContent = '[' + l.time + '] ' + l.message;
        return '<div class="log-line ' + cls + '">' + d.innerHTML + '</div>';
      }).join('');
    }
  } catch (e) {}
}

async function saveAll(btn) {
  btn.disabled = true;
  try {
    const body = {
      adminEmail: document.getElementById('adminEmail').value,
      adminPassword: document.getElementById('adminPassword').value,
      mikrotikHost: document.getElementById('mikrotikHost').value,
      mikrotikPort: Number(document.getElementById('mikrotikPort').value) || 8728,
      mikrotikUsername: document.getElementById('mikrotikUsername').value,
      mikrotikPassword: document.getElementById('mikrotikPassword').value,
      usermanVersion: document.getElementById('usermanVersion').value,
      mikrotikTls: document.getElementById('mikrotikTls').checked,
      telegramBotToken: document.getElementById('telegramBotToken').value,
      telegramChatId: document.getElementById('telegramChatId').value,
      dailyBackupEnabled: document.getElementById('dailyBackupEnabled').checked,
      portalSyncMinutes: Number(document.getElementById('portalSyncMinutes').value) || 15,
      refreshPollSec: Number(document.getElementById('refreshPollSec').value) || 20,
      webPassword: document.getElementById('webPassword').value,
    };
    const r = await fetch('/api/config', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body) });
    const res = await r.json();
    document.getElementById('adminPassword').value = '';
    document.getElementById('mikrotikPassword').value = '';
    document.getElementById('telegramBotToken').value = '';
    document.getElementById('webPassword').value = '';
    await loadConfig();
    await refreshStatus();
    if (res.warning) {
      showToast(false, 'تم الحفظ، ولكن تنبيه اتصال: ' + res.warning);
    } else {
      showToast(true, '✅ تم الحفظ بنجاح! ' + (res.mkMsg || '') + ' | ' + (res.fbMsg || ''));
    }
  } catch (e) {
    showToast(false, 'فشل الحفظ: ' + e);
  } finally {
    btn.disabled = false;
  }
}

async function pullFromCloud(btn) {
  btn.disabled = true;
  try {
    const body = {
      adminEmail: document.getElementById('adminEmail').value,
      adminPassword: document.getElementById('adminPassword').value,
    };
    const r = await fetch('/api/pull-cloud-vault', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body) });
    const res = await r.json();
    if (!res.ok) {
      showToast(false, 'تعذر السحب التلقائي: ' + res.error);
    } else {
      document.getElementById('adminPassword').value = '';
      await loadConfig();
      await refreshStatus();
      showToast(true, '✅ تم سحب بيانات الميكروتيك (' + res.mikrotikHost + ':' + res.mikrotikPort + ') تلقائياً! ' + (res.mkMsg || ''));
    }
  } catch (e) {
    showToast(false, 'خطأ اتصال: ' + e);
  } finally {
    btn.disabled = false;
  }
}

async function syncNow(btn) {
  btn.disabled = true;
  try {
    const r = await fetch('/api/sync-now', { method: 'POST' });
    const res = await r.json();
    await refreshStatus();
    if (!res.ok) showToast(false, 'فشلت المزامنة: ' + res.error);
    else showToast(true, '✅ تمت مزامنة ' + res.synced + ' مشترك مع بوابة العملاء السحابية بنجاح!');
  } finally { btn.disabled = false; }
}

async function testConn(btn) {
  btn.disabled = true;
  try {
    const r = await fetch('/api/test', { method: 'POST' });
    const res = await r.json();
    await refreshStatus();
    if (!res.ok) showToast(false, 'تنبيه فحص الاتصال: ' + res.error);
    else showToast(true, '✅ ' + res.mkMsg + ' | ' + res.fbMsg);
  } finally { btn.disabled = false; }
}

async function togglePause(btn) {
  btn.disabled = true;
  try {
    await fetch('/api/toggle-pause', { method: 'POST' });
    await refreshStatus();
  } finally { btn.disabled = false; }
}

async function testTg(btn) {
  btn.disabled = true;
  try {
    const r = await fetch('/api/test-telegram', { method: 'POST' });
    const res = await r.json();
    if (!res.ok) showToast(false, 'تليجرام: ' + res.error);
    else showToast(true, '✅ تم إرسال رسالة الاختبار إلى تليجرام!');
  } finally { btn.disabled = false; }
}

async function selfUpdate(btn) {
  btn.disabled = true;
  try {
    await fetch('/api/self-update', { method: 'POST' });
    showToast(true, '⏳ جاري تحميل وتثبيت أحدث إصدار من GitHub وإعادة تشغيل الخدمة تلقائياً خلال 15 ثانية...');
    setTimeout(() => window.location.reload(), 15000);
  } catch (e) {
    showToast(false, 'تعذر بدء التحديث: ' + e);
    btn.disabled = false;
  }
}

loadConfig();
refreshStatus();
setInterval(refreshStatus, 4000);
</script>
</body>
</html>
`
