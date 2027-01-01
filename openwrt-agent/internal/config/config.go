package config

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
)

const (
	DefaultFirebaseProjectID   = "nth-tranquility-8c43l"
	DefaultFirebaseAPIKey      = "AIzaSyDOuIYg_m9FYN1m3c-RZTmrFsDQBri26ZU"
	DefaultFirestoreDatabaseID = "ai-studio-3c2bd827-9fc3-431f-850a-3f3fbdb01da7"
	DefaultAdminEmail          = ""
	DefaultWebListenAddr       = ":8099"
)

var safeIDRe = regexp.MustCompile(`[^a-zA-Z0-9_-]+`)

// Config holds all persistent OpenWrt agent settings stored in /etc/mossadnet/config.json (0600).
type Config struct {
	AgentID      string `json:"agentId"`
	WebListen    string `json:"webListen"`
	WebPassword  string `json:"webPassword"`
	Paused       bool   `json:"paused"`

	// MikroTik Primary Router & User Manager connection
	MikrotikHost        string `json:"mikrotikHost"`
	MikrotikPort        int    `json:"mikrotikPort"`
	MikrotikTLS         bool   `json:"mikrotikTls"`
	MikrotikInsecureTLS bool   `json:"mikrotikInsecureTls"`
	MikrotikUsername    string `json:"mikrotikUsername"`
	MikrotikPassword    string `json:"mikrotikPassword"`
	UserManVersion      string `json:"usermanVersion"` // "auto" | "v7" | "v6"
	UserManURL          string `json:"usermanUrl,omitempty"`

	// Firebase Cloud Sync authentication
	AuthMode            string `json:"authMode"` // "admin_login" | "service_account"
	FirebaseProjectID   string `json:"firebaseProjectId"`
	FirebaseAPIKey      string `json:"firebaseApiKey"`
	FirestoreDatabaseID string `json:"firestoreDatabaseId"`
	AdminEmail          string `json:"adminEmail"`
	AdminPassword       string `json:"adminPassword"`
	RefreshToken        string `json:"refreshToken,omitempty"`
	ServiceAccountJSON  string `json:"serviceAccountJson,omitempty"`

	// Telegram Alerts & Daily Backups
	TelegramBotToken   string `json:"telegramBotToken"`
	TelegramChatID     string `json:"telegramChatId"`
	DailyBackupEnabled bool   `json:"dailyBackupEnabled"`

	// Intervals
	RefreshPollSec    int `json:"refreshPollSec"`
	DevicePollSec     int `json:"devicePollSec"`
	PortalSyncMinutes int `json:"portalSyncMinutes"`
}

func SanitizeID(raw string) string {
	s := safeIDRe.ReplaceAllString(strings.TrimSpace(raw), "-")
	s = strings.Trim(s, "-_")
	if s == "" {
		return "openwrt-agent"
	}
	if len(s) > 64 {
		s = s[:64]
	}
	return s
}

func Default() Config {
	host, err := os.Hostname()
	if err != nil || strings.TrimSpace(host) == "" {
		host = "router"
	}
	return Config{
		AgentID:             SanitizeID("openwrt-" + host),
		WebListen:           DefaultWebListenAddr,
		MikrotikHost:        "",
		MikrotikPort:        8728,
		MikrotikTLS:         false,
		MikrotikInsecureTLS: true,
		MikrotikUsername:    "admin",
		MikrotikPassword:    "",
		UserManVersion:      "auto",
		AuthMode:            "admin_login",
		FirebaseProjectID:   DefaultFirebaseProjectID,
		FirebaseAPIKey:      DefaultFirebaseAPIKey,
		FirestoreDatabaseID: DefaultFirestoreDatabaseID,
		AdminEmail:          DefaultAdminEmail,
		DailyBackupEnabled:  true,
		RefreshPollSec:      20,
		DevicePollSec:       30,
		PortalSyncMinutes:   15,
	}
}

func (c *Config) Normalize() {
	c.AgentID = SanitizeID(c.AgentID)
	if strings.TrimSpace(c.WebListen) == "" {
		c.WebListen = DefaultWebListenAddr
	}
	c.MikrotikHost = strings.TrimSpace(c.MikrotikHost)
	if c.MikrotikPort <= 0 || c.MikrotikPort > 65535 {
		if c.MikrotikTLS {
			c.MikrotikPort = 8729
		} else {
			c.MikrotikPort = 8728
		}
	}
	c.MikrotikUsername = strings.TrimSpace(c.MikrotikUsername)
	switch c.UserManVersion {
	case "v7", "v6", "auto":
	default:
		c.UserManVersion = "auto"
	}
	c.UserManURL = strings.TrimSpace(c.UserManURL)
	if c.AuthMode != "service_account" {
		c.AuthMode = "admin_login"
	}
	if strings.TrimSpace(c.FirebaseProjectID) == "" {
		c.FirebaseProjectID = DefaultFirebaseProjectID
	}
	if strings.TrimSpace(c.FirebaseAPIKey) == "" {
		c.FirebaseAPIKey = DefaultFirebaseAPIKey
	}
	if strings.TrimSpace(c.FirestoreDatabaseID) == "" {
		c.FirestoreDatabaseID = DefaultFirestoreDatabaseID
	}
	c.AdminEmail = strings.TrimSpace(c.AdminEmail)
	c.TelegramBotToken = strings.TrimSpace(c.TelegramBotToken)
	c.TelegramChatID = strings.TrimSpace(c.TelegramChatID)
	if c.RefreshPollSec < 5 || c.RefreshPollSec > 120 {
		c.RefreshPollSec = 20
	}
	if c.DevicePollSec < 10 || c.DevicePollSec > 600 {
		c.DevicePollSec = 30
	}
	if c.PortalSyncMinutes < 5 || c.PortalSyncMinutes > 360 {
		c.PortalSyncMinutes = 15
	}
}

func (c Config) IsFirebaseConfigured() bool {
	if c.AuthMode == "service_account" {
		return strings.TrimSpace(c.ServiceAccountJSON) != ""
	}
	return strings.TrimSpace(c.AdminEmail) != "" &&
		(strings.TrimSpace(c.AdminPassword) != "" || strings.TrimSpace(c.RefreshToken) != "")
}

func (c Config) IsMikrotikConfigured() bool {
	return strings.TrimSpace(c.MikrotikHost) != "" && strings.TrimSpace(c.MikrotikUsername) != ""
}

// Store manages thread-safe loading and atomic 0600 persistence of Config.
type Store struct {
	mu   sync.RWMutex
	path string
	cfg  Config
}

func LoadStore(path string) (*Store, error) {
	cfg := Default()
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			s := &Store{path: path, cfg: cfg}
			return s, nil
		}
		return nil, err
	}
	if len(strings.TrimSpace(string(data))) > 0 {
		if err := json.Unmarshal(data, &cfg); err != nil {
			return nil, err
		}
	}
	cfg.Normalize()
	return &Store{path: path, cfg: cfg}, nil
}

func (s *Store) Get() Config {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.cfg
}

func (s *Store) Path() string {
	return s.path
}

func (s *Store) Update(mutator func(*Config)) (Config, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.cfg
	mutator(&next)
	next.Normalize()
	if err := writeAtomic0600(s.path, next); err != nil {
		return s.cfg, err
	}
	s.cfg = next
	return next, nil
}

func writeAtomic0600(path string, cfg Config) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	encoded, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	encoded = append(encoded, '\n')
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, encoded, 0o600); err != nil {
		return err
	}
	_ = os.Chmod(tmp, 0o600)
	return os.Rename(tmp, path)
}
