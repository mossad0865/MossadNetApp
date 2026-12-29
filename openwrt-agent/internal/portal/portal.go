package portal

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/mossad0865/MossadNetApp/openwrt-agent/internal/ros"
)

const PortalKeyPepper = "mousaad-network-portal-v1"

var (
	portalKeyRe = regexp.MustCompile(`^[a-f0-9]{48}$`)
	safeIDRe    = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)
	nonIDRe     = regexp.MustCompile(`[^a-zA-Z0-9_-]`)
	phoneStrip  = regexp.MustCompile(`[\s\-().]+`)
	phoneTestRe = regexp.MustCompile(`^\+?\d{6,16}$`)
)

type Config struct {
	WispName             string
	SupportPhone         string
	CustomerPortalURL    string
	DefaultPasswordMode  string // "fixed" | "username" | "custom"
	DefaultFixedPassword string
}

func DefaultConfig() Config {
	return Config{
		WispName:             "Mossad Net",
		CustomerPortalURL:    "http://10.10.10.1/user",
		DefaultPasswordMode:  "fixed",
		DefaultFixedPassword: "0000",
	}
}

type Profile struct {
	AccessKey          string
	CustomerID         string
	Phone              string
	FullName           string
	Location           string
	Comment            string
	UMUsername         string
	PortalURL          string
	WispName           string
	SupportPhone       string
	Profile            string
	RateLimit          string
	Price              string
	Validity           string
	EndTime            string
	DownloadUsed       int64
	UploadUsed         int64
	TransferLimit      int64
	UptimeUsed         string
	UptimeLimit        string
	Status             string // "active" | "expired" | "disabled"
	Online             bool
	FramedIP           string
	PortalPassword     string
	PortalPasswordHint string
	MigratedToKey      string
	Enabled            bool
	CustomerPaused     bool
	Lat                *float64
	Lng                *float64
	LastSyncedAt       string
}

// NormalizeArabicDigits converts Arabic-Indic (٠-٩) and Extended Arabic-Indic (۰-۹) digits to ASCII 0-9.
func NormalizeArabicDigits(input string) string {
	var b strings.Builder
	b.Grow(len(input))
	for _, r := range input {
		switch {
		case r >= 0x0660 && r <= 0x0669:
			b.WriteByte(byte('0' + (r - 0x0660)))
		case r >= 0x06F0 && r <= 0x06F9:
			b.WriteByte(byte('0' + (r - 0x06F0)))
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// NormalizePortalIdentifier matches src/lib/customerPortal.ts normalizePortalIdentifier bit-for-bit.
func NormalizePortalIdentifier(raw string) string {
	ascii := strings.TrimSpace(NormalizeArabicDigits(raw))
	if ascii == "" {
		return ""
	}
	stripped := phoneStrip.ReplaceAllString(ascii, "")
	if phoneTestRe.MatchString(stripped) {
		digits := strings.TrimPrefix(stripped, "+")
		if strings.HasPrefix(digits, "0020") && len(digits) >= 13 {
			digits = "0" + digits[4:]
		} else if len(digits) == 12 && strings.HasPrefix(digits, "201") {
			digits = "0" + digits[2:]
		}
		return digits
	}
	return strings.ToLower(ascii)
}

// ComputePortalAccessKey derives the deterministic 48-char lowercase hex SHA-256 Firestore document ID.
func ComputePortalAccessKey(identifier, password string) string {
	normID := NormalizePortalIdentifier(identifier)
	normPass := strings.TrimSpace(NormalizeArabicDigits(password))
	if normID == "" || normPass == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(PortalKeyPepper + ":" + normID + ":" + normPass))
	return hex.EncodeToString(sum[:])[:48]
}

func IsValidAccessKey(k string) bool {
	return portalKeyRe.MatchString(k)
}

func SanitizePortalURL(rawURL string) string {
	const fallback = "http://10.10.10.1/user"
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return fallback
	}
	withScheme := trimmed
	lower := strings.ToLower(trimmed)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
		withScheme = "http://" + trimmed
	}
	u, err := url.Parse(withScheme)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fallback
	}
	return strings.TrimRight(u.String(), "/")
}

func ResolveCustomerPortalPassword(umUsername string, cfg Config) (password string, hint string) {
	if cfg.DefaultPasswordMode == "username" {
		return strings.TrimSpace(umUsername), "اسم المستخدم"
	}
	fixed := strings.TrimSpace(NormalizeArabicDigits(cfg.DefaultFixedPassword))
	if fixed == "" {
		fixed = "0000"
	}
	return fixed, fmt.Sprintf("موحد (%s)", fixed)
}

func sanitizeCustomerID(seed, fallback string) string {
	raw := strings.TrimSpace(seed)
	if raw == "" {
		raw = strings.TrimSpace(fallback)
	}
	if raw == "" {
		raw = "user"
	}
	cleaned := truncateRunes(nonIDRe.ReplaceAllString(raw, "_"), 64)
	if cleaned != "" && safeIDRe.MatchString(cleaned) {
		return cleaned
	}
	fb := truncateRunes(nonIDRe.ReplaceAllString(fallback, "_"), 48)
	if fb == "" {
		fb = "user"
	}
	return "cust_" + fb
}

func truncateRunes(s string, maxChars int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= maxChars {
		return string(r)
	}
	return string(r[:maxChars])
}

// BuildFromUserMan converts a MikroTik User Manager subscriber into a Firestore-valid PortalProfile,
// preserving existing phone, custom accessKey, GPS coordinates, and enabled flag when present.
func BuildFromUserMan(u ros.UMUser, cfg Config, existing *Profile, nowISO string) (Profile, bool) {
	umUsername := truncateRunes(u.Name, 80)
	if umUsername == "" {
		return Profile{}, false
	}

	rawPhone := strings.TrimSpace(u.Phone)
	preservedPhone := false
	if rawPhone == "" && existing != nil && strings.TrimSpace(existing.Phone) != "" {
		rawPhone = existing.Phone
		preservedPhone = true
	}
	phone := truncateRunes(NormalizePortalIdentifier(rawPhone), 32)
	// Only keep phone if it actually normalized from a phone/non-empty input
	if strings.TrimSpace(rawPhone) == "" {
		phone = ""
	}

	loginID := phone
	if loginID == "" {
		loginID = NormalizePortalIdentifier(umUsername)
	}
	pass, hint := ResolveCustomerPortalPassword(umUsername, cfg)
	accessKey := ComputePortalAccessKey(loginID, pass)
	portalPass := pass

	// Preserve existing accessKey & custom password if customer or admin set a custom password, or phone was preserved
	if existing != nil && IsValidAccessKey(existing.AccessKey) && existing.MigratedToKey == "" {
		hasCustomPass := existing.PortalPasswordHint == "مخصص" ||
			existing.PortalPasswordHint == "كلمة مرور مخصّصة" ||
			(strings.TrimSpace(existing.PortalPassword) != "" && strings.TrimSpace(existing.PortalPassword) != pass)
		if preservedPhone || hasCustomPass {
			accessKey = existing.AccessKey
			if strings.TrimSpace(existing.PortalPassword) != "" {
				portalPass = strings.TrimSpace(existing.PortalPassword)
			}
			if existing.PortalPasswordHint != "" {
				hint = existing.PortalPasswordHint
			}
		}
	}
	if !IsValidAccessKey(accessKey) {
		return Profile{}, false
	}

	fullName := truncateRunes(u.FullName, 120)
	if fullName == "" && existing != nil && existing.FullName != "" {
		fullName = truncateRunes(existing.FullName, 120)
	}
	if fullName == "" {
		fullName = umUsername
	}

	location := truncateRunes(u.Location, 160)
	if location == "" && existing != nil {
		location = truncateRunes(existing.Location, 160)
	}
	comment := truncateRunes(u.Comment, 200)
	if comment == "" && existing != nil {
		comment = truncateRunes(existing.Comment, 200)
	}

	status := "active"
	if u.Disabled {
		status = "disabled"
	} else if u.State == "expired" {
		status = "expired"
	}

	sameProfile := existing != nil &&
		(strings.TrimSpace(u.Profile) == "" ||
			strings.TrimSpace(existing.Profile) == "" ||
			strings.EqualFold(strings.TrimSpace(u.Profile), strings.TrimSpace(existing.Profile)))

	priceStr := ""
	if u.Price > 0 {
		priceStr = strconv.FormatFloat(u.Price, 'f', -1, 64)
	} else if sameProfile {
		priceStr = existing.Price
	}

	rateLimit := strings.TrimSpace(u.RateLimit)
	if rateLimit == "" && sameProfile {
		rateLimit = existing.RateLimit
	}

	enabled := true
	customerPaused := false
	var lat, lng *float64
	custID := sanitizeCustomerID("cust_"+nonIDRe.ReplaceAllString(umUsername, "_"), umUsername)
	if existing != nil {
		enabled = existing.Enabled
		if u.Disabled && existing.CustomerPaused {
			customerPaused = true
		}
		lat = existing.Lat
		lng = existing.Lng
		if existing.CustomerID != "" && safeIDRe.MatchString(existing.CustomerID) {
			custID = existing.CustomerID
		}
	}

	dl := u.DownloadUsed
	if dl < 0 {
		dl = 0
	}
	ul := u.UploadUsed
	if ul < 0 {
		ul = 0
	}
	tl := u.TransferLimit
	if tl < 0 {
		tl = 0
	}
	uptimeUsed := truncateRunes(u.UptimeUsed, 64)
	if uptimeUsed == "" {
		uptimeUsed = "0s"
	}

	validity := u.Validity
	if (strings.TrimSpace(validity) == "" || strings.EqualFold(strings.TrimSpace(validity), "unlimited")) &&
		sameProfile && strings.TrimSpace(existing.Validity) != "" &&
		!strings.EqualFold(strings.TrimSpace(existing.Validity), "unlimited") {
		validity = existing.Validity
	}

	endTime := strings.TrimSpace(u.EndTime)
	if endTime == "" && !u.EndTimeAuthoritative && sameProfile {
		endTime = existingEndTime(existing)
	}

	p := Profile{
		AccessKey:          accessKey,
		CustomerID:         custID,
		Phone:              phone,
		FullName:           fullName,
		Location:           location,
		Comment:            comment,
		UMUsername:         umUsername,
		PortalURL:          truncateRunes(SanitizePortalURL(cfg.CustomerPortalURL), 200),
		WispName:           truncateRunes(firstNonEmpty(cfg.WispName, "Mossad Net"), 80),
		SupportPhone:       truncateRunes(cfg.SupportPhone, 32),
		Profile:            truncateRunes(u.Profile, 80),
		RateLimit:          truncateRunes(rateLimit, 64),
		Price:              truncateRunes(priceStr, 32),
		Validity:           truncateRunes(validity, 48),
		EndTime:            truncateRunes(endTime, 64),
		DownloadUsed:       dl,
		UploadUsed:         ul,
		TransferLimit:      tl,
		UptimeUsed:         uptimeUsed,
		UptimeLimit:        truncateRunes(u.UptimeLimit, 64),
		Status:             status,
		Online:             u.Online,
		FramedIP:           truncateRunes(u.FramedIP, 45),
		PortalPassword:     truncateRunes(portalPass, 32),
		PortalPasswordHint: truncateRunes(hint, 32),
		Enabled:            enabled,
		CustomerPaused:     customerPaused,
		Lat:                lat,
		Lng:                lng,
		LastSyncedAt:       nowISO,
	}
	return p, true
}

func existingEndTime(p *Profile) string {
	if p == nil {
		return ""
	}
	return p.EndTime
}

// HasMeaningfulChange checks whether a subscriber's usage, status, package, or metadata changed enough to warrant a Firestore write.
func HasMeaningfulChange(prev *Profile, next Profile) bool {
	if prev == nil {
		return true
	}
	if prev.AccessKey != next.AccessKey ||
		prev.Status != next.Status ||
		prev.Online != next.Online ||
		prev.Enabled != next.Enabled ||
		prev.CustomerPaused != next.CustomerPaused ||
		prev.Profile != next.Profile ||
		prev.RateLimit != next.RateLimit ||
		prev.FullName != next.FullName ||
		prev.Phone != next.Phone ||
		prev.EndTime != next.EndTime ||
		prev.TransferLimit != next.TransferLimit ||
		prev.FramedIP != next.FramedIP ||
		prev.PortalPassword != next.PortalPassword {
		return true
	}
	// Write usage delta if changed by >= 1 MiB (saves Firestore daily write quota on idle connections)
	if math.Abs(float64(prev.DownloadUsed-next.DownloadUsed)) >= 1024*1024 {
		return true
	}
	if math.Abs(float64(prev.UploadUsed-next.UploadUsed)) >= 1024*1024 {
		return true
	}
	return false
}

// ToFirestoreMap converts Profile to a map strictly compliant with isValidPortalProfile in firestore.rules.
func (p Profile) ToFirestoreMap() map[string]any {
	m := map[string]any{
		"accessKey":      p.AccessKey,
		"customerId":     p.CustomerID,
		"phone":          p.Phone,
		"fullName":       p.FullName,
		"umUsername":     p.UMUsername,
		"portalUrl":      p.PortalURL,
		"profile":        p.Profile,
		"rateLimit":      p.RateLimit,
		"downloadUsed":   p.DownloadUsed,
		"uploadUsed":     p.UploadUsed,
		"transferLimit":  p.TransferLimit,
		"uptimeUsed":     p.UptimeUsed,
		"status":         p.Status,
		"online":         p.Online,
		"enabled":        p.Enabled,
		"customerPaused": p.CustomerPaused,
		"lastSyncedAt":   p.LastSyncedAt,
	}
	if p.Location != "" {
		m["location"] = p.Location
	}
	if p.Comment != "" {
		m["comment"] = p.Comment
	}
	if p.WispName != "" {
		m["wispName"] = p.WispName
	}
	if p.SupportPhone != "" {
		m["supportPhone"] = p.SupportPhone
	}
	if p.Price != "" {
		m["price"] = p.Price
	}
	if p.Validity != "" {
		m["validity"] = p.Validity
	}
	if p.EndTime != "" {
		m["endTime"] = p.EndTime
	}
	if p.UptimeLimit != "" {
		m["uptimeLimit"] = p.UptimeLimit
	}
	if p.FramedIP != "" {
		m["framedIp"] = p.FramedIP
	}
	if p.PortalPassword != "" {
		m["portalPassword"] = p.PortalPassword
	}
	if p.PortalPasswordHint != "" {
		m["portalPasswordHint"] = p.PortalPasswordHint
	}
	if p.Lat != nil && *p.Lat >= -90 && *p.Lat <= 90 {
		m["lat"] = *p.Lat
	}
	if p.Lng != nil && *p.Lng >= -180 && *p.Lng <= 180 {
		m["lng"] = *p.Lng
	}
	return m
}

func ProfileFromFirestoreMap(docID string, m map[string]any) Profile {
	str := func(k string) string {
		if v, ok := m[k]; ok && v != nil {
			return fmt.Sprintf("%v", v)
		}
		return ""
	}
	num := func(k string) int64 {
		switch v := m[k].(type) {
		case int64:
			return v
		case float64:
			return int64(v)
		case string:
			n, _ := strconv.ParseInt(v, 10, 64)
			return n
		}
		return 0
	}
	boolean := func(k string, def bool) bool {
		if v, ok := m[k].(bool); ok {
			return v
		}
		return def
	}
	var latPtr, lngPtr *float64
	if v, ok := m["lat"].(float64); ok {
		latPtr = &v
	}
	if v, ok := m["lng"].(float64); ok {
		lngPtr = &v
	}
	ak := str("accessKey")
	if ak == "" {
		ak = docID
	}
	return Profile{
		AccessKey:          ak,
		CustomerID:         str("customerId"),
		Phone:              str("phone"),
		FullName:           str("fullName"),
		Location:           str("location"),
		Comment:            str("comment"),
		UMUsername:         str("umUsername"),
		PortalURL:          str("portalUrl"),
		WispName:           str("wispName"),
		SupportPhone:       str("supportPhone"),
		Profile:            str("profile"),
		RateLimit:          str("rateLimit"),
		Price:              str("price"),
		Validity:           str("validity"),
		EndTime:            str("endTime"),
		DownloadUsed:       num("downloadUsed"),
		UploadUsed:         num("uploadUsed"),
		TransferLimit:      num("transferLimit"),
		UptimeUsed:         str("uptimeUsed"),
		UptimeLimit:        str("uptimeLimit"),
		Status:             str("status"),
		Online:             boolean("online", false),
		FramedIP:           str("framedIp"),
		PortalPassword:     str("portalPassword"),
		PortalPasswordHint: str("portalPasswordHint"),
		MigratedToKey:      str("migratedToKey"),
		Enabled:            boolean("enabled", true),
		CustomerPaused:     boolean("customerPaused", false),
		Lat:                latPtr,
		Lng:                lngPtr,
		LastSyncedAt:       str("lastSyncedAt"),
	}
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
