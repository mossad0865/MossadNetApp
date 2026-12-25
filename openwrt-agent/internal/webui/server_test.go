package webui

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/mossad0865/MossadNetApp/openwrt-agent/internal/agent"
	"github.com/mossad0865/MossadNetApp/openwrt-agent/internal/config"
)

func TestLANAndTailscaleIPGuard(t *testing.T) {
	allowed := []string{
		"127.0.0.1:54321",
		"192.168.1.50:41234",
		"10.10.10.5:33221",
		"100.95.12.34:51234", // Tailscale CGNAT 100.64.0.0/10
		"[::1]:12345",
	}
	for _, addr := range allowed {
		if !isAllowedLANOrTailscale(addr) {
			t.Fatalf("expected %s to be allowed", addr)
		}
	}

	blocked := []string{
		"8.8.8.8:44321",
		"41.33.120.15:50123",
		"100.128.0.1:12345", // outside 100.64.0.0/10
	}
	for _, addr := range blocked {
		if isAllowedLANOrTailscale(addr) {
			t.Fatalf("expected public WAN %s to be blocked", addr)
		}
	}

	tmpCfg := filepath.Join(t.TempDir(), "config.json")
	store, err := config.LoadStore(tmpCfg)
	if err != nil {
		t.Fatal(err)
	}
	runner := agent.NewRunner("1.0.22", store)
	srv := NewServer(store, runner)

	// LAN request succeeds
	reqLAN := httptest.NewRequest(http.MethodGet, "/api/status", nil)
	reqLAN.RemoteAddr = "100.88.1.2:40000" // Tailscale IP
	recLAN := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recLAN, reqLAN)
	if recLAN.Code != http.StatusOK {
		t.Fatalf("Tailscale request failed: %d", recLAN.Code)
	}

	// Public WAN request blocked with 403
	reqWAN := httptest.NewRequest(http.MethodGet, "/api/status", nil)
	reqWAN.RemoteAddr = "197.55.10.20:40000"
	recWAN := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recWAN, reqWAN)
	if recWAN.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for WAN IP, got %d", recWAN.Code)
	}
}

func TestCSRFAndConfigHardening(t *testing.T) {
	tmpCfg := filepath.Join(t.TempDir(), "config.json")
	store, err := config.LoadStore(tmpCfg)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Update(func(c *config.Config) {
		c.MikrotikHost = "127.0.0.1"
		c.MikrotikPort = 1
	}); err != nil {
		t.Fatal(err)
	}
	runner := agent.NewRunner("1.0.22", store)
	srv := NewServer(store, runner)

	// Cross-origin POST must be rejected (403)
	reqCross := httptest.NewRequest(http.MethodPost, "http://192.168.1.1:8099/api/toggle-pause", nil)
	reqCross.RemoteAddr = "192.168.1.50:41234"
	reqCross.Header.Set("Origin", "http://evil.example")
	recCross := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recCross, reqCross)
	if recCross.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-origin POST, got %d", recCross.Code)
	}

	// Cross-site Sec-Fetch-Site POST must be rejected (403)
	reqSfs := httptest.NewRequest(http.MethodPost, "http://192.168.1.1:8099/api/toggle-pause", nil)
	reqSfs.RemoteAddr = "192.168.1.50:41234"
	reqSfs.Header.Set("Sec-Fetch-Site", "cross-site")
	recSfs := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recSfs, reqSfs)
	if recSfs.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-site Sec-Fetch-Site POST, got %d", recSfs.Code)
	}

	// Same-origin partial POST to /api/config preserves MikrotikHost and updates RefreshPollSec
	body := bytes.NewBufferString(`{"refreshPollSec":30}`)
	reqCfg := httptest.NewRequest(http.MethodPost, "http://192.168.1.1:8099/api/config", body)
	reqCfg.RemoteAddr = "192.168.1.50:41234"
	reqCfg.Header.Set("Origin", "http://192.168.1.1:8099")
	reqCfg.Header.Set("Content-Type", "application/json")
	recCfg := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recCfg, reqCfg)
	if recCfg.Code != http.StatusOK {
		t.Fatalf("expected 200 for same-origin partial config POST, got %d", recCfg.Code)
	}
	gotCfg := store.Get()
	if gotCfg.MikrotikHost != "127.0.0.1" {
		t.Fatalf("partial POST wiped MikrotikHost: got %q", gotCfg.MikrotikHost)
	}
	if gotCfg.RefreshPollSec != 30 {
		t.Fatalf("expected RefreshPollSec=30, got %d", gotCfg.RefreshPollSec)
	}

	// GET /api/config exposes refreshPollSec
	reqGet := httptest.NewRequest(http.MethodGet, "http://192.168.1.1:8099/api/config", nil)
	reqGet.RemoteAddr = "192.168.1.50:41234"
	recGet := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recGet, reqGet)
	var out map[string]any
	if err := json.NewDecoder(recGet.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if out["refreshPollSec"] != float64(30) {
		t.Fatalf("expected refreshPollSec=30 in GET response, got %v", out["refreshPollSec"])
	}
}

func TestGitHubMirrorFallbackAndSHA256(t *testing.T) {
	scriptBody := []byte("#!/bin/sh\necho ok\n")
	sum := sha256.Sum256(scriptBody)
	validSums := []byte(hex.EncodeToString(sum[:]) + "  install-openwrt.sh\n")

	if err := verifyInstallScriptSHA256(scriptBody, validSums); err != nil {
		t.Fatalf("expected valid sha256 to pass: %v", err)
	}
	if err := verifyInstallScriptSHA256([]byte("#!/bin/sh\necho tampered\n"), validSums); err == nil {
		t.Fatalf("expected tampered script to fail sha256 verification")
	}

	// Simulate blocked primary (HTML 200 error page) and working mirror
	badMirror := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("<!DOCTYPE html><html>blocked</html>"))
	}))
	defer badMirror.Close()

	goodMirror := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.URL.Path, "install-openwrt.sh") {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(scriptBody)
	}))
	defer goodMirror.Close()

	client := &http.Client{Timeout: 5 * time.Second}
	got, used, err := fetchGitHubWithFallback(
		context.Background(),
		client,
		"https://github.com/mossad0865/MossadNetApp/releases/latest/download/install-openwrt.sh",
		"",
		[]string{badMirror.URL + "/", goodMirror.URL + "/"},
		64*1024,
	)
	if err != nil {
		t.Fatalf("expected fallback mirror to succeed, got error: %v", err)
	}
	if string(got) != string(scriptBody) {
		t.Fatalf("unexpected downloaded script body: %q", string(got))
	}
	if used != goodMirror.URL+"/" {
		t.Fatalf("expected used mirror %q, got %q", goodMirror.URL+"/", used)
	}
}


