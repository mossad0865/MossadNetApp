package agent

import (
	"context"
	"fmt"
	"math"
	"net"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/mossad0865/MossadNetApp/openwrt-agent/internal/config"
	"github.com/mossad0865/MossadNetApp/openwrt-agent/internal/firebase"
	"github.com/mossad0865/MossadNetApp/openwrt-agent/internal/portal"
	"github.com/mossad0865/MossadNetApp/openwrt-agent/internal/ros"
)

type LogEntry struct {
	Time    string `json:"time"`
	Level   string `json:"level"` // "info" | "ok" | "warn" | "err"
	Message string `json:"message"`
}

type StatusSnapshot struct {
	Version             string     `json:"version"`
	Arch                string     `json:"arch"`
	AgentID             string     `json:"agentId"`
	UptimeSec           int64      `json:"uptimeSec"`
	MemoryAllocMB       float64    `json:"memoryAllocMb"`
	Paused              bool       `json:"paused"`
	MikrotikConfigured  bool       `json:"mikrotikConfigured"`
	MikrotikConnected   bool       `json:"mikrotikConnected"`
	MikrotikIdentity    string     `json:"mikrotikIdentity"`
	MikrotikBoard       string     `json:"mikrotikBoard"`
	MikrotikROS         string     `json:"mikrotikRos"`
	UserManVersion      string     `json:"usermanVersion"`
	SubscribersTotal    int        `json:"subscribersTotal"`
	SubscribersActive   int        `json:"subscribersActive"`
	MikrotikLastError   string     `json:"mikrotikLastError"`
	FirebaseConfigured  bool       `json:"firebaseConfigured"`
	FirebaseConnected   bool       `json:"firebaseConnected"`
	FirebaseEmail       string     `json:"firebaseEmail"`
	FirebaseLastError   string     `json:"firebaseLastError"`
	DevicesMonitored    int        `json:"devicesMonitored"`
	DevicesUp           int        `json:"devicesUp"`
	DevicesDown         int        `json:"devicesDown"`
	InstantRepliesCount int        `json:"instantRepliesCount"`
	ControlActionsCount int        `json:"controlActionsCount"`
	CommandsExecuted    int        `json:"commandsExecuted"`
	LastPortalSyncAt    string     `json:"lastPortalSyncAt"`
	LastPortalDelta     int        `json:"lastPortalDelta"`
	LastHeartbeatAt     string     `json:"lastHeartbeatAt"`
	Logs                []LogEntry `json:"logs"`
}

type debounceRecord struct {
	status       string // "up" | "down"
	failures     int
	sinceISO     string
	downSinceSec int64
}

type trafficSample struct {
	rxBytes int64
	txBytes int64
	at      time.Time
}

type Runner struct {
	version   string
	startedAt time.Time
	store     *config.Store
	telegram  *TelegramClient

	mu       sync.RWMutex
	fbClient *firebase.Client
	fbKeySig string
	status   StatusSnapshot
	logs     []LogEntry

	syncMu sync.Mutex

	// Monitoring state
	cachedDevices     []firebase.Doc
	cachedSettings    map[string]any
	lastInventoryLoad time.Time
	debounceByDev     map[string]debounceRecord
	lastStateByDev    map[string]map[string]any
	lastStateWriteAt  map[string]time.Time
	lastMetricWriteAt map[string]time.Time
	prevTrafficByDev  map[string]trafficSample
	prevClientsByDev  map[string]int
	lastBackupDay     string
	rulesHintLogged   bool

	// Quota-saving caches & unreachable MikroTik backoff
	cachedPortalByUser  map[string]portal.Profile
	cachedPortalByKey   map[string]portal.Profile
	lastPortalCacheLoad time.Time
	cachedPortalCfg     portal.Config
	lastPortalCfgLoad   time.Time
	v6TillCache         map[string]v6TillCacheEntry
	mkFailCount         int
	mkBackoffUntil      time.Time
	lastCommandsRun     time.Time
}

type v6TillCacheEntry struct {
	endTime       string
	authoritative bool
	fetchedAt     time.Time
}

const v6TillCacheTTL = 15 * time.Minute

func NewRunner(version string, store *config.Store) *Runner {
	cfg := store.Get()
	r := &Runner{
		version:            version,
		startedAt:          time.Now(),
		store:              store,
		telegram:           NewTelegramClient(),
		debounceByDev:      make(map[string]debounceRecord),
		lastStateByDev:     make(map[string]map[string]any),
		lastStateWriteAt:   make(map[string]time.Time),
		lastMetricWriteAt:  make(map[string]time.Time),
		prevTrafficByDev:   make(map[string]trafficSample),
		prevClientsByDev:   make(map[string]int),
		cachedPortalByUser: make(map[string]portal.Profile),
		cachedPortalByKey:  make(map[string]portal.Profile),
		v6TillCache:        make(map[string]v6TillCacheEntry),
		status: StatusSnapshot{
			Version: version,
			Arch:    runtime.GOOS + "/" + runtime.GOARCH,
			AgentID: cfg.AgentID,
			Paused:  cfg.Paused,
		},
	}
	r.Logf("info", "تم تشغيل خدمة المساعد على OpenWrt (الإصدار %s - %s)", version, r.status.Arch)
	return r
}

// enrichV6TillTimes populates UMUser.EndTime on RouterOS v6 snapshots directly from User Manager's
// `/user` subscriber status page (`Till time`), because RouterOS v6 Binary API omits `till-time`.
// When targetUsers is non-empty, only those usernames are queried.
func (r *Runner) enrichV6TillTimes(ctx context.Context, snap *ros.UMSnapshot, cfg config.Config, pCfg portal.Config, targetUsers []string, forceFresh bool) {
	if snap == nil || snap.Version != "v6" || len(snap.Users) == 0 {
		return
	}

	var targetSet map[string]bool
	if len(targetUsers) > 0 {
		targetSet = make(map[string]bool, len(targetUsers))
		for _, tu := range targetUsers {
			if k := strings.ToLower(strings.TrimSpace(tu)); k != "" {
				targetSet[k] = true
			}
		}
		if len(targetSet) == 0 {
			return
		}
	}

	now := time.Now()
	var needHTTP []int
	r.mu.RLock()
	for i := range snap.Users {
		u := &snap.Users[i]
		lowerName := strings.ToLower(strings.TrimSpace(u.Name))
		if lowerName == "" {
			continue
		}
		if targetSet != nil && !targetSet[lowerName] {
			continue
		}
		if strings.TrimSpace(u.EndTime) != "" {
			u.EndTimeAuthoritative = true
			continue
		}
		if !forceFresh {
			if cached, ok := r.v6TillCache[lowerName]; ok && now.Sub(cached.fetchedAt) < v6TillCacheTTL {
				u.EndTime = cached.endTime
				u.EndTimeAuthoritative = cached.authoritative
				continue
			}
		}
		needHTTP = append(needHTTP, i)
	}
	r.mu.RUnlock()

	if len(needHTTP) == 0 {
		return
	}

	// Phase 1: Single-session MikroTik `/userman` admin web fetch using MikroTik's own admin credentials.
	// Extracts exact till-time for all v6 subscribers at once before falling back to per-user `/user` logins.
	adminSourceURL := cfg.UserManURL
	if strings.TrimSpace(adminSourceURL) == "" {
		adminSourceURL = pCfg.CustomerPortalURL
	}
	adminCandidates := ros.CandidateAdminUsermanURLs(adminSourceURL, cfg.MikrotikHost)
	if len(adminCandidates) > 0 && strings.TrimSpace(cfg.MikrotikUsername) != "" {
		adminCtx, adminCancel := context.WithTimeout(ctx, 10*time.Second)
		adminMap, adminOK := ros.FetchV6AdminUsermanTillTimes(adminCtx, adminCandidates, cfg.MikrotikUsername, cfg.MikrotikPassword)
		adminCancel()
		if adminOK && len(adminMap) > 0 {
			adminCache := make(map[string]v6TillCacheEntry, len(adminMap))
			remaining := make([]int, 0, len(needHTTP))
			fetchedAt := time.Now()
			for _, idx := range needHTTP {
				u := &snap.Users[idx]
				lowerName := strings.ToLower(strings.TrimSpace(u.Name))
				if et, ok := adminMap[lowerName]; ok && strings.TrimSpace(et) != "" {
					u.EndTime = et
					u.EndTimeAuthoritative = true
					adminCache[lowerName] = v6TillCacheEntry{
						endTime:       et,
						authoritative: true,
						fetchedAt:     fetchedAt,
					}
				} else {
					remaining = append(remaining, idx)
				}
			}
			if len(adminCache) > 0 {
				r.mu.Lock()
				for k, v := range adminCache {
					r.v6TillCache[k] = v
				}
				r.mu.Unlock()
			}
			needHTTP = remaining
			if len(needHTTP) == 0 {
				return
			}
		}
	}

	// Phase 2: Fallback per-subscriber `/user` portal sweep for any remaining subscribers
	candidates := ros.CandidateUserPortalURLs(pCfg.CustomerPortalURL, cfg.MikrotikHost)
	if len(candidates) == 0 {
		return
	}

	probeCtx, probeCancel := context.WithTimeout(ctx, 3*time.Second)
	baseURL := ros.ProbeV6PortalURL(probeCtx, candidates)
	probeCancel()
	if baseURL == "" {
		return
	}

	budget := 25 * time.Second
	if targetSet != nil {
		budget = 8 * time.Second
	}
	sweepCtx, sweepCancel := context.WithTimeout(ctx, budget)
	defer sweepCancel()

	jobs := make(chan int, len(needHTTP))
	for _, idx := range needHTTP {
		jobs <- idx
	}
	close(jobs)

	workers := 4
	if len(needHTTP) < workers {
		workers = len(needHTTP)
	}

	var (
		wg          sync.WaitGroup
		abortMu     sync.Mutex
		aborted     bool
		cacheUpdate = make(map[string]v6TillCacheEntry)
	)
	isAborted := func() bool {
		abortMu.Lock()
		defer abortMu.Unlock()
		return aborted
	}
	markAborted := func() {
		abortMu.Lock()
		aborted = true
		abortMu.Unlock()
	}

	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				if sweepCtx.Err() != nil || isAborted() {
					return
				}
				u := &snap.Users[idx]
				et, auth, reachable := ros.FetchV6UserPortalTillTime(sweepCtx, baseURL, u.Name, u.Password)
				if !reachable {
					markAborted()
					return
				}
				if auth {
					u.EndTime = et
					// On v6, only treat non-empty Till time as authoritative so "Not known" on a
					// freshly renewed first-auth profile does not wipe a valid renewal-calculated date.
					isAuth := strings.TrimSpace(et) != ""
					u.EndTimeAuthoritative = isAuth
					lowerName := strings.ToLower(strings.TrimSpace(u.Name))
					abortMu.Lock()
					cacheUpdate[lowerName] = v6TillCacheEntry{
						endTime:       et,
						authoritative: isAuth,
						fetchedAt:     time.Now(),
					}
					abortMu.Unlock()
				}
			}
		}()
	}
	wg.Wait()

	if len(cacheUpdate) > 0 {
		r.mu.Lock()
		for k, v := range cacheUpdate {
			r.v6TillCache[k] = v
		}
		r.mu.Unlock()
	}
}

func (r *Runner) recordMikrotikFailure(err error) {
	r.mu.Lock()
	r.mkFailCount++
	shift := r.mkFailCount - 1
	if shift > 4 {
		shift = 4
	}
	backoff := time.Duration(30<<shift) * time.Second
	if backoff > 5*time.Minute {
		backoff = 5 * time.Minute
	}
	r.mkBackoffUntil = time.Now().Add(backoff)
	r.status.MikrotikConnected = false
	if err != nil {
		r.status.MikrotikLastError = err.Error()
	}
	r.mu.Unlock()
}

func (r *Runner) recordMikrotikSuccess() {
	r.mu.Lock()
	r.mkFailCount = 0
	r.mkBackoffUntil = time.Time{}
	r.mu.Unlock()
}

func (r *Runner) isMikrotikInBackoff() bool {
	r.mu.RLock()
	until := r.mkBackoffUntil
	r.mu.RUnlock()
	return !until.IsZero() && time.Now().Before(until)
}

func (r *Runner) updatePortalCache(p portal.Profile) {
	if !portal.IsValidAccessKey(p.AccessKey) {
		return
	}
	r.mu.Lock()
	r.cachedPortalByKey[p.AccessKey] = p
	if uKey := strings.ToLower(strings.TrimSpace(p.UMUsername)); uKey != "" {
		r.cachedPortalByUser[uKey] = p
	}
	r.mu.Unlock()
}

func (r *Runner) Logf(level, format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	now := time.Now().Format("15:04:05")
	entry := LogEntry{Time: now, Level: level, Message: msg}

	r.mu.Lock()
	r.logs = append(r.logs, entry)
	if len(r.logs) > 80 {
		r.logs = append([]LogEntry(nil), r.logs[len(r.logs)-80:]...)
	}
	r.mu.Unlock()
	fmt.Fprintf(os.Stdout, "[%s] [%s] %s\n", now, strings.ToUpper(level), msg)
}

func (r *Runner) Snapshot() StatusSnapshot {
	cfg := r.store.Get()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)

	r.mu.RLock()
	defer r.mu.RUnlock()
	snap := r.status
	snap.AgentID = cfg.AgentID
	snap.Paused = cfg.Paused
	snap.UptimeSec = int64(time.Since(r.startedAt).Seconds())
	snap.MemoryAllocMB = math.Round((float64(ms.Sys)/(1024*1024))*10) / 10
	snap.MikrotikConfigured = cfg.IsMikrotikConfigured()
	snap.FirebaseConfigured = cfg.IsFirebaseConfigured()
	snap.Logs = make([]LogEntry, len(r.logs))
	copy(snap.Logs, r.logs)
	return snap
}

func (r *Runner) getFirebaseClient() (*firebase.Client, error) {
	cfg := r.store.Get()
	if !cfg.IsFirebaseConfigured() {
		return nil, fmt.Errorf("حساب Firebase غير مُعد بعد")
	}
	sig := strings.Join([]string{
		cfg.AuthMode, cfg.FirebaseProjectID, cfg.FirebaseAPIKey, cfg.FirestoreDatabaseID,
		cfg.AdminEmail, cfg.AdminPassword, cfg.ServiceAccountJSON,
	}, "|")

	r.mu.Lock()
	defer r.mu.Unlock()
	if r.fbClient != nil && r.fbKeySig == sig {
		return r.fbClient, nil
	}
	r.fbKeySig = sig
	r.fbClient = firebase.NewClient(firebase.AuthOptions{
		Mode:               cfg.AuthMode,
		ProjectID:          cfg.FirebaseProjectID,
		APIKey:             cfg.FirebaseAPIKey,
		DatabaseID:         cfg.FirestoreDatabaseID,
		AdminEmail:         cfg.AdminEmail,
		AdminPassword:      cfg.AdminPassword,
		RefreshToken:       cfg.RefreshToken,
		ServiceAccountJSON: cfg.ServiceAccountJSON,
		OnRefreshToken: func(newTok string) {
			_, _ = r.store.Update(func(c *config.Config) {
				c.RefreshToken = newTok
			})
		},
	})
	return r.fbClient, nil
}

func (r *Runner) rosConfig() ros.ConnConfig {
	cfg := r.store.Get()
	return ros.ConnConfig{
		Host:        cfg.MikrotikHost,
		Port:        cfg.MikrotikPort,
		Username:    cfg.MikrotikUsername,
		Password:    cfg.MikrotikPassword,
		UseTLS:      cfg.MikrotikTLS,
		InsecureTLS: cfg.MikrotikInsecureTLS,
		Timeout:     10 * time.Second,
	}
}

// TestConnections verifies MikroTik and Firebase connectivity on demand for the Web UI.
func (r *Runner) TestConnections(ctx context.Context) (mkMsg string, fbMsg string, err error) {
	cfg := r.store.Get()
	var errs []string

	if cfg.IsFirebaseConfigured() {
		fb, fbErr := r.getFirebaseClient()
		if fbErr != nil {
			errs = append(errs, fbErr.Error())
		} else if email, _, authErr := fb.Authenticate(ctx); authErr != nil {
			r.mu.Lock()
			r.status.FirebaseConnected = false
			r.status.FirebaseLastError = authErr.Error()
			r.mu.Unlock()
			errs = append(errs, authErr.Error())
		} else {
			r.mu.Lock()
			r.status.FirebaseConnected = true
			r.status.FirebaseEmail = email
			r.status.FirebaseLastError = ""
			r.mu.Unlock()
			fbMsg = fmt.Sprintf("متصل بسحابة Firebase (%s)", email)
		}
	} else {
		fbMsg = "لم يتم إدخال بيانات Firebase بعد"
	}

	if cfg.IsMikrotikConfigured() {
		sess, mkErr := ros.Connect(r.rosConfig())
		if mkErr != nil {
			r.mu.Lock()
			r.status.MikrotikConnected = false
			r.status.MikrotikLastError = mkErr.Error()
			r.mu.Unlock()
			errs = append(errs, mkErr.Error())
		} else {
			defer sess.Close()
			snap, umErr := sess.FetchUserManSnapshot(cfg.UserManVersion)
			r.mu.Lock()
			r.status.MikrotikConnected = true
			r.status.MikrotikLastError = ""
			if snap != nil {
				r.status.MikrotikIdentity = snap.Identity
				r.status.MikrotikBoard = snap.BoardName
				r.status.MikrotikROS = snap.ROSVersion
				r.status.UserManVersion = snap.Version
				r.status.SubscribersTotal = len(snap.Users)
				r.status.SubscribersActive = snap.ActiveCount
			}
			r.mu.Unlock()
			if umErr != nil {
				mkMsg = fmt.Sprintf("متصل بالميكروتيك (%s) - ملاحظة UserMan: %s", snap.Identity, umErr.Error())
			} else {
				mkMsg = fmt.Sprintf("متصل بالميكروتيك (%s - UserMan %s - %d مشترك)", snap.Identity, snap.Version, len(snap.Users))
			}
		}
	} else {
		mkMsg = "لم يتم إدخال عنوان الميكروتيك بعد"
	}

	if len(errs) > 0 {
		return mkMsg, fbMsg, fmt.Errorf("%s", strings.Join(errs, " | "))
	}
	return mkMsg, fbMsg, nil
}

// PullMikrotikFromCloudVault fetches /adminVault/main from Firestore and populates local MikroTik credentials.
func (r *Runner) PullMikrotikFromCloudVault(ctx context.Context) (config.Config, error) {
	fb, err := r.getFirebaseClient()
	if err != nil {
		return r.store.Get(), err
	}
	email, _, err := fb.Authenticate(ctx)
	if err != nil {
		return r.store.Get(), err
	}
	doc, exists, err := fb.GetDocument(ctx, "adminVault", "main")
	if err != nil {
		return r.store.Get(), err
	}
	if !exists {
		return r.store.Get(), fmt.Errorf("لا توجد إعدادات ميكروتيك محفوظة بعد في السحابة (adminVault/main)")
	}
	str := func(k string) string {
		if v, ok := doc.Fields[k]; ok && v != nil {
			return strings.TrimSpace(fmt.Sprintf("%v", v))
		}
		return ""
	}
	host := str("mikrotikHost")
	if host == "" {
		return r.store.Get(), fmt.Errorf("لم يتم العثور على عنوان IP الميكروتيك داخل السحابة")
	}
	port := 8728
	switch pv := doc.Fields["mikrotikPort"].(type) {
	case int64:
		port = int(pv)
	case float64:
		port = int(pv)
	}
	proto := str("mikrotikProtocol")
	useTLS := proto == "api-ssl"
	if (proto == "rest-http" || proto == "rest-https") && (port == 80 || port == 443) {
		port = 8728
	}
	user := str("mikrotikUsername")
	pass := str("mikrotikPassword")
	umVer := str("usermanVersion")
	umURL := str("usermanUrl")

	updated, err := r.store.Update(func(c *config.Config) {
		c.MikrotikHost = host
		c.MikrotikPort = port
		c.MikrotikTLS = useTLS
		if user != "" {
			c.MikrotikUsername = user
		}
		if pass != "" {
			c.MikrotikPassword = pass
		}
		if umVer == "v7" || umVer == "v6" || umVer == "auto" {
			c.UserManVersion = umVer
		}
		if umURL != "" {
			c.UserManURL = umURL
		}
	})
	if err == nil {
		r.mu.Lock()
		r.status.FirebaseConnected = true
		r.status.FirebaseEmail = email
		r.mu.Unlock()
		r.Logf("ok", "تم سحب إعدادات الميكروتيك (%s:%d) تلقائياً من حسابك السحابي", updated.MikrotikHost, updated.MikrotikPort)
	}
	return updated, err
}

// Run starts the 3 background loops honoring configured RefreshPollSec, DevicePollSec, and PortalSyncMinutes.
func (r *Runner) Run(ctx context.Context) {
	// Attempt initial cloud vault auto-fill if Firebase is ready but MikroTik host is empty
	go func() {
		cfg := r.store.Get()
		if cfg.IsFirebaseConfigured() && !cfg.IsMikrotikConfigured() {
			cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
			_, _ = r.PullMikrotikFromCloudVault(cctx)
			cancel()
		}
		// Initial full check + portal delta sync shortly after boot
		time.Sleep(2 * time.Second)
		r.runFastCycle(ctx)
		r.runDeviceCycle(ctx)
		_, _ = r.SyncPortalProfilesNow(ctx, true)
	}()

	scheduler := time.NewTicker(1 * time.Second)
	defer scheduler.Stop()

	lastFastRun := time.Now()
	lastDevRun := time.Now()
	lastPortalRun := time.Now()

	for {
		select {
		case <-ctx.Done():
			r.Logf("info", "جاري إيقاف خدمة المساعد بأمان...")
			return
		case now := <-scheduler.C:
			cfg := r.store.Get()
			if cfg.Paused {
				continue
			}
			fastInterval := time.Duration(cfg.RefreshPollSec) * time.Second
			if fastInterval < 5*time.Second {
				fastInterval = 20 * time.Second
			}
			devInterval := time.Duration(cfg.DevicePollSec) * time.Second
			if devInterval < 10*time.Second {
				devInterval = 30 * time.Second
			}
			portalInterval := time.Duration(cfg.PortalSyncMinutes) * time.Minute
			if portalInterval < 5*time.Minute {
				portalInterval = 15 * time.Minute
			}

			if now.Sub(lastFastRun) >= fastInterval {
				lastFastRun = now
				r.runFastCycle(ctx)
			}
			if now.Sub(lastDevRun) >= devInterval {
				lastDevRun = now
				r.runDeviceCycle(ctx)
			}
			if now.Sub(lastPortalRun) >= portalInterval {
				lastPortalRun = now
				_, _ = r.SyncPortalProfilesNow(ctx, true)
			}
		}
	}
}

func (r *Runner) loadPortalConfig(ctx context.Context, fb *firebase.Client) portal.Config {
	r.mu.RLock()
	if !r.lastPortalCfgLoad.IsZero() && time.Since(r.lastPortalCfgLoad) < 30*time.Minute {
		cached := r.cachedPortalCfg
		r.mu.RUnlock()
		return cached
	}
	r.mu.RUnlock()

	pc := portal.DefaultConfig()
	doc, exists, err := fb.GetDocument(ctx, "portalConfig", "main")
	if err != nil || !exists {
		return pc
	}
	str := func(k string) string {
		if v, ok := doc.Fields[k]; ok && v != nil {
			return strings.TrimSpace(fmt.Sprintf("%v", v))
		}
		return ""
	}
	if v := str("wispName"); v != "" {
		pc.WispName = v
	}
	if v := str("supportPhone"); v != "" {
		pc.SupportPhone = v
	}
	if v := str("customerPortalUrl"); v != "" {
		pc.CustomerPortalURL = v
	}
	if v := str("defaultPasswordMode"); v == "fixed" || v == "username" || v == "custom" {
		pc.DefaultPasswordMode = v
	}
	if v := str("defaultFixedPassword"); v != "" {
		pc.DefaultFixedPassword = v
	}
	r.mu.Lock()
	r.cachedPortalCfg = pc
	r.lastPortalCfgLoad = time.Now()
	r.mu.Unlock()
	return pc
}

// runFastCycle checks pending customer control/refresh requests and (every 60s) remote admin commands.
func (r *Runner) runFastCycle(ctx context.Context) {
	cfg := r.store.Get()
	if !cfg.IsFirebaseConfigured() || !cfg.IsMikrotikConfigured() {
		return
	}
	// Skip Firestore queries & writes while MikroTik is in unreachable backoff to protect daily quota
	if r.isMikrotikInBackoff() {
		return
	}
	fb, err := r.getFirebaseClient()
	if err != nil {
		return
	}
	cctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()

	if email, _, authErr := fb.Authenticate(cctx); authErr == nil {
		r.mu.Lock()
		r.status.FirebaseConnected = true
		r.status.FirebaseEmail = email
		r.status.FirebaseLastError = ""
		r.mu.Unlock()
	} else {
		r.mu.Lock()
		r.status.FirebaseConnected = false
		r.status.FirebaseLastError = authErr.Error()
		r.mu.Unlock()
		return
	}

	r.fulfillControlRequests(cctx, fb, cfg)
	if !r.isMikrotikInBackoff() {
		r.fulfillRefreshRequests(cctx, fb, cfg)
	}
	if !r.isMikrotikInBackoff() {
		r.lastCommandsRun = time.Now()
		cmdCtx, cmdCancel := context.WithTimeout(ctx, 60*time.Second)
		r.executePendingCommands(cmdCtx, fb, cfg)
		cmdCancel()
	}
}

// fulfillControlRequests processes customer self-service package pause/resume requests (/portalControlRequests/{accessKey}).
func (r *Runner) fulfillControlRequests(ctx context.Context, fb *firebase.Client, cfg config.Config) {
	docs, err := fb.QueryFieldIn(ctx, "portalControlRequests", "status", []string{"pending", "processing"}, 20)
	if err != nil || len(docs) == 0 {
		return
	}

	var claimable []firebase.Doc
	now := time.Now()
	for _, d := range docs {
		if !portal.IsValidAccessKey(d.ID) {
			continue
		}
		st := fmt.Sprintf("%v", d.Fields["status"])
		if st == "pending" {
			claimable = append(claimable, d)
			continue
		}
		if st == "processing" {
			if ut, parseErr := time.Parse(time.RFC3339Nano, d.UpdateTime); parseErr == nil && now.Sub(ut) > 25*time.Second {
				claimable = append(claimable, d)
			}
		}
	}
	if len(claimable) == 0 {
		return
	}

	r.syncMu.Lock()
	defer r.syncMu.Unlock()

	claimOps := make([]firebase.CommitOp, 0, len(claimable))
	for _, d := range claimable {
		claimOps = append(claimOps, firebase.CommitOp{
			Collection: "portalControlRequests",
			DocID:      d.ID,
			IsPatch:    true,
			Fields: map[string]any{
				"status": "processing",
				"note":   "جاري تنفيذ الأمر مباشرة على الميكروتيك (سيرفر OpenWrt)...",
			},
			DeleteFields: []string{"completedAt"},
		})
	}
	if err := fb.CommitWrites(ctx, claimOps); err != nil {
		return
	}

	sess, err := ros.Connect(r.rosConfig())
	if err != nil {
		r.recordMikrotikFailure(err)
		var releaseOps []firebase.CommitOp
		for _, d := range claimable {
			releaseOps = append(releaseOps, firebase.CommitOp{
				Collection: "portalControlRequests",
				DocID:      d.ID,
				IsPatch:    true,
				Fields: map[string]any{
					"status": "pending",
					"note":   "تعذر الوصول للميكروتيك مؤقتاً، سيتم إعادة المحاولة تلقائياً...",
				},
				DeleteFields: []string{"completedAt"},
			})
		}
		_ = fb.CommitWrites(ctx, releaseOps)
		return
	}
	defer sess.Close()
	r.recordMikrotikSuccess()

	type completedToggle struct {
		accessKey string
		umUser    string
		pause     bool
		kicked    int
		existing  *portal.Profile
	}

	var finishOps []firebase.CommitOp
	var succeeded []completedToggle

	for _, reqDoc := range claimable {
		targetKey := reqDoc.ID
		action := strings.ToLower(strings.TrimSpace(fmt.Sprintf("%v", reqDoc.Fields["action"])))
		umUser := strings.TrimSpace(fmt.Sprintf("%v", reqDoc.Fields["umUsername"]))
		if (action != "pause" && action != "resume") || umUser == "" {
			finishOps = append(finishOps, firebase.CommitOp{
				Collection: "portalControlRequests",
				DocID:      targetKey,
				IsPatch:    true,
				Fields: map[string]any{
					"status": "failed",
					"note":   "طلب تحكم غير صالح.",
				},
				ServerTimeFields: []string{"completedAt"},
			})
			continue
		}

		exDoc, exists, getErr := fb.GetDocument(ctx, "portalProfiles", targetKey)
		if getErr != nil || !exists {
			finishOps = append(finishOps, firebase.CommitOp{
				Collection: "portalControlRequests",
				DocID:      targetKey,
				IsPatch:    true,
				Fields: map[string]any{
					"status": "failed",
					"note":   "لم يُعثر على ملف البوابة للمشترك.",
				},
				ServerTimeFields: []string{"completedAt"},
			})
			continue
		}

		exProf := portal.ProfileFromFirestoreMap(exDoc.ID, exDoc.Fields)
		if !exProf.Enabled {
			finishOps = append(finishOps, firebase.CommitOp{
				Collection: "portalControlRequests",
				DocID:      targetKey,
				IsPatch:    true,
				Fields: map[string]any{
					"status": "failed",
					"note":   "دخول البوابة موقوف لهذا الحساب من الإدارة.",
				},
				ServerTimeFields: []string{"completedAt"},
			})
			continue
		}

		// Prevent admin-suspended subscribers from re-enabling themselves
		if action == "resume" && !exProf.CustomerPaused {
			finishOps = append(finishOps, firebase.CommitOp{
				Collection: "portalControlRequests",
				DocID:      targetKey,
				IsPatch:    true,
				Fields: map[string]any{
					"status": "failed",
					"note":   "هذا الحساب موقوف من قِبل إدارة الشبكة ولا يمكن تشغيله ذاتياً — يرجى التواصل مع الإدارة.",
				},
				ServerTimeFields: []string{"completedAt"},
			})
			continue
		}

		pauseBool := action == "pause"
		kicked, toggleErr := sess.ToggleSubscriberPackage(cfg.UserManVersion, umUser, pauseBool)
		if toggleErr != nil {
			finishOps = append(finishOps, firebase.CommitOp{
				Collection: "portalControlRequests",
				DocID:      targetKey,
				IsPatch:    true,
				Fields: map[string]any{
					"status": "failed",
					"note":   truncateStr(toggleErr.Error(), 230),
				},
				ServerTimeFields: []string{"completedAt"},
			})
			continue
		}

		exCopy := exProf
		succeeded = append(succeeded, completedToggle{
			accessKey: targetKey,
			umUser:    umUser,
			pause:     pauseBool,
			kicked:    kicked,
			existing:  &exCopy,
		})
	}

	if len(succeeded) > 0 {
		pCfg := r.loadPortalConfig(ctx, fb)
		userByLower := make(map[string]ros.UMUser)
		if snap, snapErr := sess.FetchUserManSnapshot(cfg.UserManVersion); snapErr == nil && snap != nil {
			r.updateMikrotikStatusFromSnap(snap)
			for _, u := range snap.Users {
				userByLower[strings.ToLower(strings.TrimSpace(u.Name))] = u
			}
		}

		nowISO := time.Now().UTC().Format(time.RFC3339)
		for _, item := range succeeded {
			var nextProf portal.Profile
			if matched, ok := userByLower[strings.ToLower(item.umUser)]; ok {
				if built, valid := portal.BuildFromUserMan(matched, pCfg, item.existing, nowISO); valid {
					nextProf = built
				} else {
					nextProf = *item.existing
				}
			} else {
				nextProf = *item.existing
			}

			nextProf.AccessKey = item.accessKey
			nextProf.Enabled = true
			nextProf.LastSyncedAt = nowISO
			var doneNote string
			if item.pause {
				nextProf.Status = "disabled"
				nextProf.Online = false
				nextProf.FramedIP = ""
				nextProf.CustomerPaused = true
				if item.kicked > 0 {
					doneNote = fmt.Sprintf("تم إيقاف الباقة مؤقتاً وفصل %d جلسة نشطة فوراً — يمكنك تشغيلها في أي وقت.", item.kicked)
				} else {
					doneNote = "تم إيقاف الباقة مؤقتاً بنجاح — يمكنك إعادة تشغيلها في أي وقت."
				}
			} else {
				nextProf.CustomerPaused = false
				if nextProf.Status == "disabled" || nextProf.Status == "" {
					nextProf.Status = "active"
				}
				doneNote = "تم تشغيل الباقة بنجاح — الإنترنت مفعّل وجاهز للاتصال الآن."
			}

			r.updatePortalCache(nextProf)
			finishOps = append(finishOps, firebase.CommitOp{
				Collection:       "portalProfiles",
				DocID:            item.accessKey,
				IsPatch:          false,
				Fields:           nextProf.ToFirestoreMap(),
				ServerTimeFields: []string{"updatedAt"},
			})
			finishOps = append(finishOps, firebase.CommitOp{
				Collection: "portalControlRequests",
				DocID:      item.accessKey,
				IsPatch:    true,
				Fields: map[string]any{
					"status": "done",
					"note":   truncateStr(doneNote, 230),
				},
				ServerTimeFields: []string{"completedAt"},
			})
		}
	}

	if len(finishOps) > 0 {
		if err := fb.CommitWrites(ctx, finishOps); err == nil && len(succeeded) > 0 {
			r.mu.Lock()
			r.status.ControlActionsCount += len(succeeded)
			r.mu.Unlock()
			for _, item := range succeeded {
				actLabel := "تشغيل الباقة"
				if item.pause {
					actLabel = "إيقاف الباقة وفصل الجلسة"
				}
				r.Logf("ok", "تحكم ذاتي للعميل (%s): تم %s بنجاح", item.umUser, actLabel)
			}
		}
	}
}

func (r *Runner) fulfillRefreshRequests(ctx context.Context, fb *firebase.Client, cfg config.Config) {
	docs, err := fb.QueryFieldIn(ctx, "portalRefreshRequests", "status", []string{"pending", "processing"}, 20)
	if err != nil || len(docs) == 0 {
		return
	}

	var claimable []firebase.Doc
	now := time.Now()
	for _, d := range docs {
		if !portal.IsValidAccessKey(d.ID) {
			continue
		}
		st := fmt.Sprintf("%v", d.Fields["status"])
		if st == "pending" {
			claimable = append(claimable, d)
			continue
		}
		// Recover stale 'processing' orders older than 25 seconds
		if st == "processing" {
			if ut, parseErr := time.Parse(time.RFC3339Nano, d.UpdateTime); parseErr == nil {
				if now.Sub(ut) > 25*time.Second {
					claimable = append(claimable, d)
				}
			}
		}
	}
	if len(claimable) == 0 {
		return
	}

	r.syncMu.Lock()
	defer r.syncMu.Unlock()

	// Claim orders immediately
	claimOps := make([]firebase.CommitOp, 0, len(claimable))
	for _, d := range claimable {
		claimOps = append(claimOps, firebase.CommitOp{
			Collection: "portalRefreshRequests",
			DocID:      d.ID,
			IsPatch:    true,
			Fields: map[string]any{
				"status": "processing",
				"note":   "جاري سحب القراءة الحية من الميكروتيك (سيرفر OpenWrt)...",
			},
			DeleteFields: []string{"completedAt"},
		})
	}
	if err := fb.CommitWrites(ctx, claimOps); err != nil {
		return
	}

	sess, err := ros.Connect(r.rosConfig())
	if err != nil {
		r.recordMikrotikFailure(err)
		// Release back to pending once; backoff prevents repeated write storms during outage
		var releaseOps []firebase.CommitOp
		for _, d := range claimable {
			releaseOps = append(releaseOps, firebase.CommitOp{
				Collection: "portalRefreshRequests",
				DocID:      d.ID,
				IsPatch:    true,
				Fields: map[string]any{
					"status": "pending",
					"note":   "تعذر الوصول للميكروتيك مؤقتاً، سيتم إعادة المحاولة تلقائياً...",
				},
				DeleteFields: []string{"completedAt"},
			})
		}
		_ = fb.CommitWrites(ctx, releaseOps)
		return
	}
	defer sess.Close()
	r.recordMikrotikSuccess()

	snap, err := sess.FetchUserManSnapshot(cfg.UserManVersion)
	if err != nil {
		r.Logf("warn", "فشل قراءة اليوزر مانجر لطلبات التحديث: %v", err)
		return
	}
	r.updateMikrotikStatusFromSnap(snap)

	pCfg := r.loadPortalConfig(ctx, fb)
	refreshTargets := make([]string, 0, len(claimable))
	for _, reqDoc := range claimable {
		if u := strings.TrimSpace(fmt.Sprintf("%v", reqDoc.Fields["umUsername"])); u != "" {
			refreshTargets = append(refreshTargets, u)
		}
	}
	r.enrichV6TillTimes(ctx, snap, cfg, pCfg, refreshTargets, true)

	userByLower := make(map[string]ros.UMUser, len(snap.Users))
	for _, u := range snap.Users {
		userByLower[strings.ToLower(strings.TrimSpace(u.Name))] = u
	}

	nowISO := time.Now().UTC().Format(time.RFC3339)
	var finishOps []firebase.CommitOp
	fulfilled := 0

	for _, reqDoc := range claimable {
		targetKey := reqDoc.ID
		umUser := strings.ToLower(strings.TrimSpace(fmt.Sprintf("%v", reqDoc.Fields["umUsername"])))
		matched, ok := userByLower[umUser]
		if !ok {
			finishOps = append(finishOps, firebase.CommitOp{
				Collection: "portalRefreshRequests",
				DocID:      targetKey,
				IsPatch:    true,
				Fields: map[string]any{
					"status": "failed",
					"note":   "لم يُعثر على حساب المشترك داخل اليوزر مانجر",
				},
				ServerTimeFields: []string{"completedAt"},
			})
			continue
		}

		var existingPtr *portal.Profile
		if exDoc, exists, getErr := fb.GetDocument(ctx, "portalProfiles", targetKey); getErr == nil && exists {
			exProf := portal.ProfileFromFirestoreMap(exDoc.ID, exDoc.Fields)
			existingPtr = &exProf
		}

		built, valid := portal.BuildFromUserMan(matched, pCfg, existingPtr, nowISO)
		if valid {
			// Keep the exact requested accessKey so the customer's active portal session sees the live update
			built.AccessKey = targetKey
			r.updatePortalCache(built)
			finishOps = append(finishOps, firebase.CommitOp{
				Collection:       "portalProfiles",
				DocID:            targetKey,
				IsPatch:          false,
				Fields:           built.ToFirestoreMap(),
				ServerTimeFields: []string{"updatedAt"},
			})
		}
		finishOps = append(finishOps, firebase.CommitOp{
			Collection: "portalRefreshRequests",
			DocID:      targetKey,
			IsPatch:    true,
			Fields: map[string]any{
				"status": "done",
				"note":   "تم التحديث اللحظي مباشرة من الميكروتيك (OpenWrt 24/7)",
			},
			ServerTimeFields: []string{"completedAt"},
		})
		fulfilled++
	}

	if err := fb.CommitWrites(ctx, finishOps); err == nil && fulfilled > 0 {
		r.mu.Lock()
		r.status.InstantRepliesCount += fulfilled
		r.mu.Unlock()
		r.Logf("ok", "تم الرد اللحظي وتحديث استهلاك %d عميل مباشرة من الميكروتيك", fulfilled)
	}
}

// resolveActivePortalProfile follows any customer password-migration chain (`migratedToKey`)
// up to 5 hops so OpenWrt always updates the subscriber's current active profile and never
// resurrects a disabled tombstone document.
func (r *Runner) resolveActivePortalProfile(ctx context.Context, fb *firebase.Client, startKey string) (string, *portal.Profile) {
	curKey := strings.TrimSpace(startKey)
	if !portal.IsValidAccessKey(curKey) {
		return curKey, nil
	}
	visited := make(map[string]bool, 6)
	for hop := 0; hop < 5; hop++ {
		if visited[curKey] {
			break
		}
		visited[curKey] = true
		exDoc, exists, getErr := fb.GetDocument(ctx, "portalProfiles", curKey)
		if getErr != nil || !exists {
			return curKey, nil
		}
		exProf := portal.ProfileFromFirestoreMap(exDoc.ID, exDoc.Fields)
		if exProf.MigratedToKey != "" && portal.IsValidAccessKey(exProf.MigratedToKey) {
			r.mu.Lock()
			delete(r.cachedPortalByKey, curKey)
			r.mu.Unlock()
			curKey = exProf.MigratedToKey
			continue
		}
		return curKey, &exProf
	}
	return curKey, nil
}

func (r *Runner) executePendingCommands(ctx context.Context, fb *firebase.Client, cfg config.Config) {
	docs, err := fb.QueryFieldIn(ctx, "commands", "status", []string{"pending"}, 10)
	if err != nil || len(docs) == 0 {
		return
	}

	for _, cmdDoc := range docs {
		cmdType := strings.TrimSpace(fmt.Sprintf("%v", cmdDoc.Fields["type"]))
		params, _ := cmdDoc.Fields["params"].(map[string]any)
		paramStr := func(k string) string {
			if v, ok := params[k]; ok && v != nil {
				return strings.TrimSpace(fmt.Sprintf("%v", v))
			}
			return ""
		}

		_ = fb.CommitWrites(ctx, []firebase.CommitOp{{
			Collection: "commands",
			DocID:      cmdDoc.ID,
			IsPatch:    true,
			Fields:     map[string]any{"status": "running"},
		}})

		if cmdType == "sync_portal_now" {
			updated, syncErr := r.SyncPortalProfilesNow(ctx, false)
			finalStatus := "done"
			finalResult := fmt.Sprintf("تمت مزامنة جميع العملاء عبر OpenWrt بنجاح (تم تحديث %d عميل).", updated)
			if syncErr != nil {
				finalStatus = "failed"
				finalResult = "فشل مزامنة العملاء عبر OpenWrt: " + syncErr.Error()
				r.Logf("err", "فشل أمر المزامنة الفورية (%s): %v", cmdDoc.ID, syncErr)
			} else {
				r.Logf("ok", "تم تنفيذ أمر المزامنة الفورية عبر OpenWrt (تحديث %d عميل)", updated)
			}
			_ = fb.CommitWrites(ctx, []firebase.CommitOp{{
				Collection: "commands",
				DocID:      cmdDoc.ID,
				IsPatch:    true,
				Fields: map[string]any{
					"status": finalStatus,
					"result": truncateStr(finalResult, 450),
				},
			}})
			r.mu.Lock()
			r.status.CommandsExecuted++
			r.mu.Unlock()
			continue
		}

		sess, connErr := ros.Connect(r.rosConfig())
		if connErr != nil {
			r.recordMikrotikFailure(connErr)
			failMsg := "فشل الاتصال بالميكروتيك: " + connErr.Error()
			failOps := []firebase.CommitOp{{
				Collection: "commands",
				DocID:      cmdDoc.ID,
				IsPatch:    true,
				Fields: map[string]any{
					"status": "failed",
					"result": truncateStr(failMsg, 450),
				},
			}}
			if cmdType == "renew_package" {
				if renewalID := paramStr("renewalId"); renewalID != "" {
					failOps = append(failOps, firebase.CommitOp{
						Collection: "renewalRequests",
						DocID:      renewalID,
						IsPatch:    true,
						Fields: map[string]any{
							"executionStatus": "failed",
							"executionNote":   truncateStr(failMsg, 290),
						},
					})
				}
			}
			_ = fb.CommitWrites(ctx, failOps)
			continue
		}
		r.recordMikrotikSuccess()

		resMsg, execErr := sess.ExecuteRemoteCommand(cmdType, params)
		if execErr == nil && cmdType == "backup_now" && cfg.TelegramBotToken != "" && cfg.TelegramChatID != "" {
			if fname, data, bErr := sess.ExportCompactSummary(cfg.UserManVersion); bErr == nil {
				_ = r.telegram.SendDocument(ctx, cfg.TelegramBotToken, cfg.TelegramChatID, fname, data, "📦 نسخة احتياطية فورية من وحدة OpenWrt")
			}
		}

		// When an auto-renewal command succeeds, immediately sync that subscriber's fresh portalProfile
		var postOps []firebase.CommitOp
		if cmdType == "renew_package" {
			clientName := paramStr("clientName")
			rawTargetKey := paramStr("accessKey")
			renewalID := paramStr("renewalId")
			reqProf := paramStr("profile")

			if execErr == nil && clientName != "" && portal.IsValidAccessKey(rawTargetKey) {
				targetKey, existingPtr := r.resolveActivePortalProfile(ctx, fb, rawTargetKey)
				nowTime := time.Now()
				nowISO := nowTime.UTC().Format(time.RFC3339)
				var refreshed portal.Profile
				hasRefreshed := false
				if snap, snapErr := sess.FetchUserManSnapshot(cfg.UserManVersion); snapErr == nil && snap != nil {
					r.updateMikrotikStatusFromSnap(snap)
					pCfg := r.loadPortalConfig(ctx, fb)
					r.enrichV6TillTimes(ctx, snap, cfg, pCfg, []string{clientName}, true)
					// Never carry over a stale pre-renewal EndTime when building the renewed profile
					var buildExistingPtr *portal.Profile
					if existingPtr != nil {
						exClean := *existingPtr
						exClean.EndTime = ""
						buildExistingPtr = &exClean
					}
					for _, u := range snap.Users {
						if strings.EqualFold(strings.TrimSpace(u.Name), clientName) {
							if built, valid := portal.BuildFromUserMan(u, pCfg, buildExistingPtr, nowISO); valid {
								refreshed = built
								hasRefreshed = true
							}
							break
						}
					}
				}
				if !hasRefreshed && existingPtr != nil {
					refreshed = *existingPtr
					refreshed.DownloadUsed = 0
					refreshed.UploadUsed = 0
					refreshed.UptimeUsed = "0s"
					refreshed.EndTime = ""
					if reqProf != "" {
						refreshed.Profile = reqProf
					}
					hasRefreshed = true
				}
				if hasRefreshed {
					if strings.TrimSpace(refreshed.EndTime) == "" {
						effVal := strings.TrimSpace(refreshed.Validity)
						if effVal == "" && existingPtr != nil {
							effVal = strings.TrimSpace(existingPtr.Validity)
						}
						if effVal == "" {
							effVal = "30d"
						}
						if !strings.EqualFold(effVal, "unlimited") && !strings.EqualFold(effVal, "infinite") && effVal != "مفتوح" {
							if calcEnd := ros.ComputeEndTimeFromValidity(effVal, nowTime); calcEnd != "" {
								refreshed.EndTime = calcEnd
							} else if fallbackEnd := ros.ComputeEndTimeFromValidity("30d", nowTime); fallbackEnd != "" {
								refreshed.EndTime = fallbackEnd
							}
						}
					}
					refreshed.AccessKey = targetKey
					refreshed.Enabled = true
					refreshed.CustomerPaused = false
					refreshed.Status = "active"
					refreshed.LastSyncedAt = nowISO
					r.updatePortalCache(refreshed)
					postOps = append(postOps, firebase.CommitOp{
						Collection:       "portalProfiles",
						DocID:            targetKey,
						IsPatch:          false,
						Fields:           refreshed.ToFirestoreMap(),
						ServerTimeFields: []string{"updatedAt"},
					})
				}
			}

			if renewalID != "" {
				execSt := "completed"
				execNote := resMsg
				if execErr != nil {
					execSt = "failed"
					execNote = "فشل التنفيذ على الميكروتيك: " + execErr.Error()
				}
				postOps = append(postOps, firebase.CommitOp{
					Collection: "renewalRequests",
					DocID:      renewalID,
					IsPatch:    true,
					Fields: map[string]any{
						"executionStatus": execSt,
						"executionNote":   truncateStr(execNote, 290),
					},
				})
			}

			if cfg.TelegramBotToken != "" && cfg.TelegramChatID != "" {
				if execErr == nil {
					_ = r.telegram.SendHTML(ctx, cfg.TelegramBotToken, cfg.TelegramChatID,
						fmt.Sprintf("✅ <b>اكتمل التجديد التلقائي — Mossad Net</b>\nالمشترك: <code>%s</code>\nالباقة: <b>%s</b>\nتم تصفير الاستهلاك وإعادة التفعيل على الميكروتيك بنجاح.", clientName, reqProf))
				} else {
					_ = r.telegram.SendHTML(ctx, cfg.TelegramBotToken, cfg.TelegramChatID,
						fmt.Sprintf("⚠️ <b>تعذر التجديد التلقائي — Mossad Net</b>\nالمشترك: <code>%s</code>\nالباقة: <b>%s</b>\nالسبب: %s", clientName, reqProf, truncateStr(execErr.Error(), 200)))
				}
			}
		}
		_ = sess.Close()

		st := "done"
		if execErr != nil {
			st = "failed"
			resMsg = "فشل التنفيذ: " + execErr.Error()
		}
		allOps := append([]firebase.CommitOp{{
			Collection: "commands",
			DocID:      cmdDoc.ID,
			IsPatch:    true,
			Fields: map[string]any{
				"status": st,
				"result": truncateStr(resMsg, 480),
			},
		}}, postOps...)
		if err := fb.CommitWrites(ctx, allOps); err != nil {
			r.noteRulesHintIfNeeded(err)
		} else {
			r.mu.Lock()
			r.status.CommandsExecuted++
			r.mu.Unlock()
			r.Logf("ok", "تم تنفيذ أمر (%s): %s", cmdType, resMsg)
		}
	}
}

// SyncPortalProfilesNow performs a quota-saving delta sync of all MikroTik User Manager subscribers to Firestore /portalProfiles.
func (r *Runner) SyncPortalProfilesNow(ctx context.Context, deltaOnly bool) (int, error) {
	r.syncMu.Lock()
	defer r.syncMu.Unlock()

	cfg := r.store.Get()
	if !cfg.IsFirebaseConfigured() || !cfg.IsMikrotikConfigured() {
		return 0, fmt.Errorf("يرجى حفظ إعدادات الميكروتيك و Firebase أولاً")
	}
	fb, err := r.getFirebaseClient()
	if err != nil {
		return 0, err
	}
	if email, _, err := fb.Authenticate(ctx); err != nil {
		return 0, err
	} else {
		r.mu.Lock()
		r.status.FirebaseConnected = true
		r.status.FirebaseEmail = email
		r.mu.Unlock()
	}

	sess, err := ros.Connect(r.rosConfig())
	if err != nil {
		r.recordMikrotikFailure(err)
		return 0, err
	}
	defer sess.Close()
	r.recordMikrotikSuccess()

	snap, err := sess.FetchUserManSnapshot(cfg.UserManVersion)
	if err != nil {
		return 0, err
	}
	r.updateMikrotikStatusFromSnap(snap)

	pCfg := r.loadPortalConfig(ctx, fb)
	r.enrichV6TillTimes(ctx, snap, cfg, pCfg, nil, !deltaOnly)

	authoritativeByUser := make(map[string]bool, len(snap.Users))
	for _, u := range snap.Users {
		authoritativeByUser[strings.ToLower(strings.TrimSpace(u.Name))] = u.EndTimeAuthoritative
	}

	existingByUser := make(map[string]portal.Profile)
	existingByKey := make(map[string]portal.Profile)

	loadFreshExisting := func() error {
		existingDocs, listErr := fb.ListDocuments(ctx, "portalProfiles", 2000)
		if listErr != nil {
			return listErr
		}
		existingByKey = make(map[string]portal.Profile, len(existingDocs))
		existingByUser = make(map[string]portal.Profile, len(existingDocs))
		for _, d := range existingDocs {
			prof := portal.ProfileFromFirestoreMap(d.ID, d.Fields)
			// Skip superseded old keys created when a customer changed their app password
			if prof.MigratedToKey != "" {
				continue
			}
			existingByKey[prof.AccessKey] = prof
			uKey := strings.ToLower(strings.TrimSpace(prof.UMUsername))
			if uKey != "" {
				if prev, exists := existingByUser[uKey]; !exists || (!prev.Enabled && prof.Enabled) {
					existingByUser[uKey] = prof
				}
			}
		}
		r.mu.Lock()
		r.cachedPortalByKey = make(map[string]portal.Profile, len(existingByKey))
		for k, v := range existingByKey {
			r.cachedPortalByKey[k] = v
		}
		r.cachedPortalByUser = make(map[string]portal.Profile, len(existingByUser))
		for k, v := range existingByUser {
			r.cachedPortalByUser[k] = v
		}
		r.lastPortalCacheLoad = time.Now()
		r.mu.Unlock()
		return nil
	}

	r.mu.RLock()
	useCache := deltaOnly && len(r.cachedPortalByKey) > 0 && time.Since(r.lastPortalCacheLoad) < 2*time.Hour
	if useCache {
		for k, v := range r.cachedPortalByKey {
			existingByKey[k] = v
		}
		for k, v := range r.cachedPortalByUser {
			existingByUser[k] = v
		}
	}
	r.mu.RUnlock()

	if !useCache {
		if listErr := loadFreshExisting(); listErr != nil {
			return 0, listErr
		}
	}

	nowISO := time.Now().UTC().Format(time.RFC3339)
	buildOps := func() ([]firebase.CommitOp, []portal.Profile) {
		var outOps []firebase.CommitOp
		var outProfs []portal.Profile
		for _, u := range snap.Users {
			var exPtr *portal.Profile
			if ex, ok := existingByUser[strings.ToLower(strings.TrimSpace(u.Name))]; ok {
				exCopy := ex
				exPtr = &exCopy
			}
			built, ok := portal.BuildFromUserMan(u, pCfg, exPtr, nowISO)
			if !ok {
				continue
			}
			prevKeyProf, hasSameKey := existingByKey[built.AccessKey]
			var cmpPtr *portal.Profile
			if hasSameKey {
				cmpPtr = &prevKeyProf
			}
			if !deltaOnly || portal.HasMeaningfulChange(cmpPtr, built) {
				outOps = append(outOps, firebase.CommitOp{
					Collection:       "portalProfiles",
					DocID:            built.AccessKey,
					IsPatch:          false,
					Fields:           built.ToFirestoreMap(),
					ServerTimeFields: []string{"updatedAt"},
				})
				outProfs = append(outProfs, built)
			}
		}
		return outOps, outProfs
	}

	ops, writtenProfiles := buildOps()

	// Guard against stale cache overwriting a customer password-migration tombstone (`migratedToKey`).
	// If few profiles changed, verify each target key directly; if many changed, refresh the cache first.
	if useCache && len(ops) > 0 {
		if len(ops) > 15 {
			if listErr := loadFreshExisting(); listErr == nil {
				ops, writtenProfiles = buildOps()
			}
		} else {
			for idx := range ops {
				origKey := ops[idx].DocID
				activeKey, liveProf := r.resolveActivePortalProfile(ctx, fb, origKey)
				if activeKey != origKey && portal.IsValidAccessKey(activeKey) {
					wp := writtenProfiles[idx]
					wp.AccessKey = activeKey
					if liveProf != nil {
						if strings.TrimSpace(liveProf.PortalPassword) != "" {
							wp.PortalPassword = liveProf.PortalPassword
						}
						if strings.TrimSpace(liveProf.PortalPasswordHint) != "" {
							wp.PortalPasswordHint = liveProf.PortalPasswordHint
						}
						wp.Enabled = liveProf.Enabled
						if wp.EndTime == "" && liveProf.EndTime != "" && !authoritativeByUser[strings.ToLower(strings.TrimSpace(wp.UMUsername))] {
							wp.EndTime = liveProf.EndTime
						}
					}
					writtenProfiles[idx] = wp
					ops[idx].DocID = activeKey
					ops[idx].Fields = wp.ToFirestoreMap()
				}
			}
		}
	}

	if len(ops) > 0 {
		if err := fb.CommitWrites(ctx, ops); err != nil {
			return 0, err
		}
		for _, wp := range writtenProfiles {
			r.updatePortalCache(wp)
		}
	}

	r.mu.Lock()
	r.status.LastPortalSyncAt = nowISO
	r.status.LastPortalDelta = len(ops)
	r.mu.Unlock()
	r.Logf("ok", "اكتملت مزامنة بوابة العملاء: إجمالي %d مشترك (تم تحديث %d متغير فقط لتوفير الكوتا)", len(snap.Users), len(ops))
	return len(ops), nil
}

// runDeviceCycle polls registered LAN devices, sends Telegram down/recovery alerts, writes heartbeats, and runs daily backups.
func (r *Runner) runDeviceCycle(ctx context.Context) {
	cfg := r.store.Get()
	if !cfg.IsFirebaseConfigured() {
		return
	}
	fb, err := r.getFirebaseClient()
	if err != nil {
		return
	}
	cctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()

	if time.Since(r.lastInventoryLoad) >= 2*time.Minute || len(r.cachedDevices) == 0 {
		if devs, dErr := fb.ListDocuments(cctx, "devices", 400); dErr == nil {
			r.cachedDevices = devs
			r.lastInventoryLoad = time.Now()
		}
		if setDoc, exists, sErr := fb.GetDocument(cctx, "settings", "main"); sErr == nil && exists {
			r.cachedSettings = setDoc.Fields
		}
	}

	tgEnabled := true
	if r.cachedSettings != nil {
		if b, ok := r.cachedSettings["telegramEnabled"].(bool); ok {
			tgEnabled = b
		}
	}
	bulkDropThreshold := 5
	if r.cachedSettings != nil {
		if n, ok := r.cachedSettings["bulkDropCount"].(int64); ok && n >= 2 {
			bulkDropThreshold = int(n)
		}
	}

	type pollResult struct {
		doc       firebase.Doc
		name      string
		ip        string
		site      string
		devType   string
		maint     bool
		alive     bool
		latencyMs float64
		lossPct   float64
		telemetry *ros.RouterTelemetry
	}

	var enabledDevs []firebase.Doc
	for _, d := range r.cachedDevices {
		if en, ok := d.Fields["enabled"].(bool); !ok || en {
			enabledDevs = append(enabledDevs, d)
		}
	}

	results := make([]pollResult, len(enabledDevs))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 8)

	for i, devDoc := range enabledDevs {
		wg.Add(1)
		go func(idx int, d firebase.Doc) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			ip := strings.TrimSpace(fmt.Sprintf("%v", d.Fields["ip"]))
			name := strings.TrimSpace(fmt.Sprintf("%v", d.Fields["name"]))
			site := strings.TrimSpace(fmt.Sprintf("%v", d.Fields["site"]))
			dtype := strings.TrimSpace(fmt.Sprintf("%v", d.Fields["type"]))
			maint, _ := d.Fields["maintenanceMode"].(bool)

			pr := pollResult{doc: d, name: name, ip: ip, site: site, devType: dtype, maint: maint}
			if ip == "" {
				results[idx] = pr
				return
			}

			// Only pull RouterOS API telemetry with primary credentials on the matching primary MikroTik IP
			if cfg.IsMikrotikConfigured() && strings.EqualFold(ip, cfg.MikrotikHost) {
				rc := r.rosConfig()
				rc.Host = ip
				rc.Timeout = 6 * time.Second
				t0 := time.Now()
				if sess, cErr := ros.Connect(rc); cErr == nil {
					pr.latencyMs = math.Round(float64(time.Since(t0).Microseconds())/100.0) / 10.0
					pr.alive = true
					pr.lossPct = 0
					if tel, tErr := sess.FetchRouterTelemetry(d.ID); tErr == nil {
						pr.telemetry = tel
					}
					_ = sess.Close()
					results[idx] = pr
					return
				}
			}

			alive, lat, loss := probeHost(ip)
			pr.alive = alive
			pr.latencyMs = lat
			pr.lossPct = loss
			results[idx] = pr
		}(i, devDoc)
	}
	wg.Wait()

	now := time.Now().UTC()
	nowISO := now.Format(time.RFC3339)
	var stateOps []firebase.CommitOp
	var alertOps []firebase.CommitOp
	upCount, downCount := 0, 0

	for _, pr := range results {
		devID := pr.doc.ID
		prev, hasPrev := r.debounceByDev[devID]
		if !hasPrev {
			prev = debounceRecord{status: "up", sinceISO: nowISO}
		}

		changed := false
		if pr.alive {
			if prev.status == "down" {
				changed = true
				prev.sinceISO = nowISO
			}
			prev.status = "up"
			prev.failures = 0
		} else {
			prev.failures++
			if prev.status != "down" && prev.failures >= 3 {
				prev.status = "down"
				prev.sinceISO = nowISO
				prev.downSinceSec = now.Unix()
				changed = true
			}
		}
		r.debounceByDev[devID] = prev

		if prev.status == "down" {
			downCount++
		} else {
			upCount++
		}

		if changed && !pr.maint {
			alertID := fmt.Sprintf("owrt_%s_%d", config.SanitizeID(devID), now.UnixMilli())
			if prev.status == "down" {
				msg := fmt.Sprintf("انقطع الاتصال بالجهاز %s (%s) في %s بعد 3 محاولات فاشلة.", pr.name, pr.ip, pr.site)
				r.Logf("err", "%s", msg)
				alertOps = append(alertOps, firebase.CommitOp{
					Collection: "alerts",
					DocID:      alertID,
					Fields: map[string]any{
						"ts":         nowISO,
						"deviceId":   devID,
						"deviceName": truncateStr(pr.name, 100),
						"site":       truncateStr(pr.site, 80),
						"level":      "critical",
						"kind":       "device_down",
						"message":    truncateStr(msg, 480),
						"resolvedAt": nil,
					},
				})
				if tgEnabled && cfg.TelegramBotToken != "" && cfg.TelegramChatID != "" {
					_ = r.telegram.SendHTML(cctx, cfg.TelegramBotToken, cfg.TelegramChatID,
						fmt.Sprintf("🔴 <b>انقطاع جهاز — Mossad Net</b>\nالجهاز: <b>%s</b>\nالعنوان: <code>%s</code>\nالموقع: %s", pr.name, pr.ip, pr.site))
				}
			} else if prev.status == "up" && prev.downSinceSec > 0 {
				downMin := int((now.Unix() - prev.downSinceSec) / 60)
				if downMin < 1 {
					downMin = 1
				}
				msg := fmt.Sprintf("عاد الجهاز %s (%s) للعمل في %s بعد انقطاع %d دقيقة.", pr.name, pr.ip, pr.site, downMin)
				r.Logf("ok", "%s", msg)
				alertOps = append(alertOps, firebase.CommitOp{
					Collection: "alerts",
					DocID:      alertID,
					Fields: map[string]any{
						"ts":         nowISO,
						"deviceId":   devID,
						"deviceName": truncateStr(pr.name, 100),
						"site":       truncateStr(pr.site, 80),
						"level":      "info",
						"kind":       "device_recovered",
						"message":    truncateStr(msg, 480),
						"resolvedAt": nil,
					},
				})
				if tgEnabled && cfg.TelegramBotToken != "" && cfg.TelegramChatID != "" {
					_ = r.telegram.SendHTML(cctx, cfg.TelegramBotToken, cfg.TelegramChatID,
						fmt.Sprintf("🟢 <b>عودة جهاز للعمل — Mossad Net</b>\nالجهاز: <b>%s</b>\nالموقع: %s\nمدة الانقطاع: %d دقيقة", pr.name, pr.site, downMin))
				}
			}
		}

		var rxBps, txBps int64
		var cpuVal, memVal, tempVal any = nil, nil, nil
		var uptimeVal any = nil
		clientsOnline := 0

		if pr.telemetry != nil {
			cpuVal = math.Round(pr.telemetry.CPULoad*10) / 10
			memVal = math.Round(pr.telemetry.MemPct*10) / 10
			if pr.telemetry.TempC != nil {
				tempVal = *pr.telemetry.TempC
			}
			uptimeVal = pr.telemetry.UptimeSec
			clientsOnline = pr.telemetry.ClientsOnline

			if prevSample, ok := r.prevTrafficByDev[devID]; ok {
				dt := now.Sub(prevSample.at).Seconds()
				if dt >= 1 && pr.telemetry.TotalRxBytes >= prevSample.rxBytes && pr.telemetry.TotalTxBytes >= prevSample.txBytes {
					rxBps = int64(float64(pr.telemetry.TotalRxBytes-prevSample.rxBytes) * 8.0 / dt)
					txBps = int64(float64(pr.telemetry.TotalTxBytes-prevSample.txBytes) * 8.0 / dt)
				}
			}
			r.prevTrafficByDev[devID] = trafficSample{
				rxBytes: pr.telemetry.TotalRxBytes,
				txBytes: pr.telemetry.TotalTxBytes,
				at:      now,
			}

			// Bulk client drop check
			if prevCnt, ok := r.prevClientsByDev[devID]; ok && !pr.maint {
				if dropped := prevCnt - clientsOnline; dropped >= bulkDropThreshold {
					msg := fmt.Sprintf("انقطاع جماعي: فقدان %d عملاء معاً على %s (%s).", dropped, pr.name, pr.site)
					r.Logf("warn", "%s", msg)
					if tgEnabled && cfg.TelegramBotToken != "" && cfg.TelegramChatID != "" {
						_ = r.telegram.SendHTML(cctx, cfg.TelegramBotToken, cfg.TelegramChatID, "⚠️ <b>انقطاع جماعي — Mossad Net</b>\n"+msg)
					}
				}
			}
			r.prevClientsByDev[devID] = clientsOnline
		}

		statePayload := map[string]any{
			"deviceId":      devID,
			"status":        prev.status,
			"latencyMs":     pr.latencyMs,
			"packetLoss":    pr.lossPct,
			"cpu":           cpuVal,
			"memPct":        memVal,
			"temp":          tempVal,
			"uptimeSec":     uptimeVal,
			"rxBps":         rxBps,
			"txBps":         txBps,
			"clientsOnline": int64(clientsOnline),
			"lastSeen":      nowISO,
			"since":         prev.sinceISO,
		}

		if shouldWriteDeviceState(r.lastStateByDev[devID], statePayload, r.lastStateWriteAt[devID], now) {
			stateOps = append(stateOps, firebase.CommitOp{
				Collection: "deviceState",
				DocID:      devID,
				Fields:     statePayload,
			})
			r.lastStateByDev[devID] = statePayload
			r.lastStateWriteAt[devID] = now
		}

		// Write historical metric point every 5 minutes to keep Firestore usage minimal
		if now.Sub(r.lastMetricWriteAt[devID]) >= 5*time.Minute {
			r.lastMetricWriteAt[devID] = now
			tsSec := now.Unix()
			stateOps = append(stateOps, firebase.CommitOp{
				Collection: fmt.Sprintf("metrics/%s/points", devID),
				DocID:      strconv.FormatInt(tsSec, 10),
				Fields: map[string]any{
					"ts":          tsSec,
					"latencyMs":   pr.latencyMs,
					"packetLoss":  pr.lossPct,
					"cpu":         cpuVal,
					"memPct":      memVal,
					"rxBps":       rxBps,
					"txBps":       txBps,
					"downsampled": false,
				},
			})
		}
	}

	// Also refresh primary MikroTik connection badge if no device doc matched it
	if cfg.IsMikrotikConfigured() && len(enabledDevs) == 0 {
		if sess, cErr := ros.Connect(r.rosConfig()); cErr == nil {
			if snap, sErr := sess.FetchUserManSnapshot(cfg.UserManVersion); sErr == nil {
				r.updateMikrotikStatusFromSnap(snap)
			}
			_ = sess.Close()
		}
	}

	host, _ := os.Hostname()
	if host == "" {
		host = "openwrt"
	}
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)

	r.mu.RLock()
	lastPortalAt := r.status.LastPortalSyncAt
	instantCnt := r.status.InstantRepliesCount
	ctrlCnt := r.status.ControlActionsCount
	r.mu.RUnlock()

	hbFields := map[string]any{
		"agentId":             cfg.AgentID,
		"hostname":            truncateStr(host, 120),
		"version":             truncateStr(r.version, 32),
		"mode":                "live",
		"paused":              cfg.Paused,
		"devicesMonitored":    int64(len(enabledDevs)),
		"lastHeartbeat":       nowISO,
		"platform":            "openwrt",
		"arch":                runtime.GOARCH,
		"memoryUsedBytes":     int64(ms.Sys),
		"instantRepliesCount": int64(instantCnt),
		"controlActionsCount": int64(ctrlCnt),
	}
	if lastPortalAt != "" {
		hbFields["lastPortalSyncAt"] = lastPortalAt
	}
	stateOps = append(stateOps, firebase.CommitOp{
		Collection: "agentStatus",
		DocID:      cfg.AgentID,
		Fields:     hbFields,
	})
	stateOps = append(stateOps, alertOps...)

	if err := fb.CommitWrites(cctx, stateOps); err != nil {
		r.noteRulesHintIfNeeded(err)
	} else {
		r.mu.Lock()
		r.status.LastHeartbeatAt = nowISO
		r.mu.Unlock()
	}

	r.mu.Lock()
	r.status.DevicesMonitored = len(enabledDevs)
	r.status.DevicesUp = upCount
	r.status.DevicesDown = downCount
	r.mu.Unlock()

	// Automated daily backup to Telegram at 03:00 Africa/Cairo (UTC+2)
	cairoLoc := time.FixedZone("Africa/Cairo", 2*3600)
	localNow := now.In(cairoLoc)
	today := localNow.Format("2006-01-02")
	if cfg.DailyBackupEnabled && localNow.Hour() == 3 && r.lastBackupDay != today &&
		cfg.IsMikrotikConfigured() && cfg.TelegramBotToken != "" && cfg.TelegramChatID != "" {
		r.lastBackupDay = today
		if sess, cErr := ros.Connect(r.rosConfig()); cErr == nil {
			if fname, data, bErr := sess.ExportCompactSummary(cfg.UserManVersion); bErr == nil {
				if sErr := r.telegram.SendDocument(cctx, cfg.TelegramBotToken, cfg.TelegramChatID, fname, data,
					"📦 النسخة الاحتياطية اليومية التلقائية للميكروتيك (OpenWrt 24/7 — كلمات المرور مخفية للأمان)"); sErr == nil {
					r.Logf("ok", "تم إرسال النسخة الاحتياطية اليومية (%s) إلى تليجرام بنجاح", fname)
				}
			}
			_ = sess.Close()
		}
	}
}

func (r *Runner) SendTelegramTest(ctx context.Context) error {
	cfg := r.store.Get()
	if cfg.TelegramBotToken == "" || cfg.TelegramChatID == "" {
		return fmt.Errorf("يرجى إدخال Bot Token و Chat ID أولاً")
	}
	return r.telegram.SendHTML(ctx, cfg.TelegramBotToken, cfg.TelegramChatID,
		fmt.Sprintf("✅ <b>اختبار تليجرام — Mossad Net OpenWrt</b>\nسيرفر الأكسس (<code>%s</code>) متصل وجاهز لإرسال التنبيهات والنسخ الاحتياطية 24/7.", cfg.AgentID))
}

func (r *Runner) updateMikrotikStatusFromSnap(snap *ros.UMSnapshot) {
	if snap == nil {
		return
	}
	r.mu.Lock()
	r.status.MikrotikConnected = true
	r.status.MikrotikLastError = ""
	r.status.MikrotikIdentity = snap.Identity
	r.status.MikrotikBoard = snap.BoardName
	r.status.MikrotikROS = snap.ROSVersion
	r.status.UserManVersion = snap.Version
	r.status.SubscribersTotal = len(snap.Users)
	r.status.SubscribersActive = snap.ActiveCount
	r.mu.Unlock()
}

func (r *Runner) noteRulesHintIfNeeded(err error) {
	if err == nil || r.rulesHintLogged {
		return
	}
	if strings.Contains(err.Error(), "403") || strings.Contains(err.Error(), "PERMISSION_DENIED") {
		r.rulesHintLogged = true
		r.Logf("warn", "ملاحظة: لتفعيل كتابة حالة الأجهزة ونبضة الأكسس في التطبيق، انشر آخر نسخة من firestore.rules في Firebase Console (مزامنة العملاء والتحديث اللحظي يعملان بالفعل).")
	}
}

func shouldWriteDeviceState(prev, curr map[string]any, lastAt, now time.Time) bool {
	if prev == nil || now.Sub(lastAt) >= 60*time.Second {
		return true
	}
	if prev["status"] != curr["status"] {
		return true
	}
	pLat, _ := prev["latencyMs"].(float64)
	cLat, _ := curr["latencyMs"].(float64)
	if math.Abs(pLat-cLat) >= 5.0 {
		return true
	}
	pCli, _ := prev["clientsOnline"].(int64)
	cCli, _ := curr["clientsOnline"].(int64)
	return math.Abs(float64(pCli-cCli)) >= 2
}

var (
	pingLossRe = regexp.MustCompile(`(\d+(?:\.\d+)?)%\s*packet loss`)
	pingAvgRe  = regexp.MustCompile(`=\s*[\d.]+/([\d.]+)/`)
)

// probeHost runs busybox/iputils ping -c 2 -W 1, falling back to fast TCP port probes if ICMP is unavailable.
func probeHost(ip string) (alive bool, latencyMs float64, lossPct float64) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "ping", "-c", "2", "-W", "1", ip)
	out, err := cmd.CombinedOutput()
	text := string(out)
	if m := pingLossRe.FindStringSubmatch(text); len(m) == 2 {
		loss, _ := strconv.ParseFloat(m[1], 64)
		var avg float64
		if am := pingAvgRe.FindStringSubmatch(text); len(am) == 2 {
			avg, _ = strconv.ParseFloat(am[1], 64)
		}
		return loss < 100.0, math.Round(avg*10) / 10, loss
	}
	if err == nil {
		return true, 1.0, 0
	}

	// Fallback TCP probe across common router/CPE ports
	for _, port := range []string{"80", "443", "8728", "8291", "22"} {
		t0 := time.Now()
		conn, dErr := net.DialTimeout("tcp", net.JoinHostPort(ip, port), 900*time.Millisecond)
		if dErr == nil {
			_ = conn.Close()
			ms := math.Round(float64(time.Since(t0).Microseconds())/100.0) / 10.0
			return true, ms, 0
		}
	}
	return false, 0, 100
}

func truncateStr(s string, maxChars int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= maxChars {
		return string(r)
	}
	return string(r[:maxChars])
}
