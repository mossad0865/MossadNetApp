package webui

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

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
