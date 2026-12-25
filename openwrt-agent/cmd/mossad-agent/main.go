package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"syscall"
	"time"

	"github.com/mossad0865/MossadNetApp/openwrt-agent/internal/agent"
	"github.com/mossad0865/MossadNetApp/openwrt-agent/internal/config"
	"github.com/mossad0865/MossadNetApp/openwrt-agent/internal/webui"
)

// Version is injected at build time via -ldflags="-X main.Version=..."
var Version = "1.0.0"

func main() {
	// Keep memory footprint tiny (~8-12 MB) alongside tailscaled on OpenWrt routers
	debug.SetGCPercent(50)
	debug.SetMemoryLimit(20 * 1024 * 1024)

	configPath := flag.String("config", "/etc/mossadnet/config.json", "Path to persistent JSON configuration file")
	listenOverride := flag.String("listen", "", "Optional override for Web UI listen address (default :8099)")
	showVersion := flag.Bool("version", false, "Print version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Printf("mossad-agent %s\n", Version)
		return
	}

	store, err := config.LoadStore(*configPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Failed loading config %s: %v\n", *configPath, err)
		os.Exit(1)
	}
	if *listenOverride != "" {
		_, _ = store.Update(func(c *config.Config) {
			c.WebListen = *listenOverride
		})
	}

	runner := agent.NewRunner(Version, store)
	ui := webui.NewServer(store, runner)

	cfg := store.Get()
	httpSrv := &http.Server{
		Addr:              cfg.WebListen,
		Handler:           ui.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		runner.Logf("info", "لوحة إعدادات الويب العربية جاهزة على المنفذ %s (الشبكة المحلية و Tailscale)", cfg.WebListen)
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			runner.Logf("err", "خطأ في تشغيل خادم الويب على %s: %v", cfg.WebListen, err)
		}
	}()

	runner.Run(ctx)

	shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(shutCtx)
}
