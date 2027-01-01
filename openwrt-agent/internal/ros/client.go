package ros

import (
	"bufio"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"regexp"
	"strings"
	"time"
)

type ConnConfig struct {
	Host        string
	Port        int
	Username    string
	Password    string
	UseTLS      bool
	InsecureTLS bool
	Timeout     time.Duration
}

type Session struct {
	conn     net.Conn
	r        *bufio.Reader
	username string
}

// Connect opens a RouterOS Binary API TCP/TLS connection and authenticates (6.43+ inline + pre-6.43 MD5 challenge fallback).
func Connect(cfg ConnConfig) (*Session, error) {
	timeout := cfg.Timeout
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	port := cfg.Port
	if port <= 0 {
		if cfg.UseTLS {
			port = 8729
		} else {
			port = 8728
		}
	}
	addr := net.JoinHostPort(strings.TrimSpace(cfg.Host), fmt.Sprintf("%d", port))
	dialer := &net.Dialer{Timeout: timeout}

	var conn net.Conn
	var err error
	if cfg.UseTLS {
		tlsCfg := &tls.Config{
			InsecureSkipVerify: cfg.InsecureTLS, //nolint:gosec // LAN RouterOS self-signed cert support
		}
		if net.ParseIP(cfg.Host) == nil {
			tlsCfg.ServerName = cfg.Host
		}
		conn, err = tls.DialWithDialer(dialer, "tcp", addr, tlsCfg)
	} else {
		conn, err = dialer.Dial("tcp", addr)
	}
	if err != nil {
		return nil, fmt.Errorf("فشل الاتصال بالميكروتيك (%s): %w", addr, err)
	}

	s := &Session{
		conn:     conn,
		r:        bufio.NewReaderSize(conn, 32*1024),
		username: strings.TrimSpace(cfg.Username),
	}

	if err := s.login(cfg.Username, cfg.Password, timeout); err != nil {
		_ = conn.Close()
		return nil, err
	}
	return s, nil
}

func (s *Session) Close() error {
	if s == nil || s.conn == nil {
		return nil
	}
	return s.conn.Close()
}

// CommandRaw sends words and collects all reply sentences until !done or !fatal.
func (s *Session) CommandRaw(words []string, timeout time.Duration) ([]Sentence, error) {
	if timeout <= 0 {
		timeout = 12 * time.Second
	}
	_ = s.conn.SetDeadline(time.Now().Add(timeout))
	pkt, err := EncodeSentence(words)
	if err != nil {
		return nil, err
	}
	if _, err := s.conn.Write(pkt); err != nil {
		return nil, err
	}

	var replies []Sentence
	for {
		sent, err := ReadSentence(s.r)
		if err != nil {
			return replies, err
		}
		replies = append(replies, sent)
		if sent.Type == "!done" || sent.Type == "!fatal" {
			return replies, nil
		}
	}
}

// Command executes words and returns all !re attribute maps, or an error if !trap/!fatal occurred.
func (s *Session) Command(words []string, timeout time.Duration) ([]map[string]string, error) {
	replies, err := s.CommandRaw(words, timeout)
	if err != nil {
		return nil, err
	}
	var rows []map[string]string
	var trapMsg string
	for _, rep := range replies {
		switch rep.Type {
		case "!re":
			rows = append(rows, rep.Attrs)
		case "!trap", "!fatal":
			if trapMsg == "" {
				msg := rep.Attrs["message"]
				if msg == "" {
					msg = "خطأ من راوتر الميكروتيك (" + rep.Type + ")"
				}
				trapMsg = msg
			}
		case "!done":
			// Preserve scalar =ret= (e.g., =count-only=) if no !re rows were emitted
			if len(rows) == 0 && len(rep.Attrs) > 0 {
				rows = append(rows, rep.Attrs)
			}
		}
	}
	if trapMsg != "" {
		return rows, errors.New(trapMsg)
	}
	return rows, nil
}

func (s *Session) login(username, password string, timeout time.Duration) error {
	replies, err := s.CommandRaw([]string{"/login", "=name=" + username, "=password=" + password}, timeout)
	if err != nil {
		return fmt.Errorf("فشل تسجيل الدخول للميكروتيك: %w", err)
	}
	var doneSent *Sentence
	var trapSent *Sentence
	for i := range replies {
		switch replies[i].Type {
		case "!done":
			doneSent = &replies[i]
		case "!trap", "!fatal":
			if trapSent == nil {
				trapSent = &replies[i]
			}
		}
	}

	// Pre-6.43 RouterOS may return !trap on inline =name/=password; retry empty /login for MD5 challenge.
	if trapSent != nil && (doneSent == nil || doneSent.Attrs["ret"] == "") {
		chalReplies, chalErr := s.CommandRaw([]string{"/login"}, timeout)
		if chalErr == nil {
			for i := range chalReplies {
				if chalReplies[i].Type == "!done" && chalReplies[i].Attrs["ret"] != "" {
					doneSent = &chalReplies[i]
					trapSent = nil
					break
				}
			}
		}
	}

	if trapSent != nil {
		msg := trapSent.Attrs["message"]
		if msg == "" {
			msg = "اسم المستخدم أو كلمة المرور للميكروتيك غير صحيحة"
		}
		return errors.New(msg)
	}

	if doneSent != nil && doneSent.Attrs["ret"] != "" {
		respHex, err := ComputeLegacyMD5Response(password, doneSent.Attrs["ret"])
		if err != nil {
			return fmt.Errorf("فشل حساب استجابة MD5 للميكروتيك: %w", err)
		}
		legReplies, err := s.CommandRaw([]string{"/login", "=name=" + username, "=response=" + respHex}, timeout)
		if err != nil {
			return err
		}
		for _, r := range legReplies {
			if r.Type == "!trap" || r.Type == "!fatal" {
				msg := r.Attrs["message"]
				if msg == "" {
					msg = "فشل تسجيل الدخول (MD5) للميكروتيك"
				}
				return errors.New(msg)
			}
		}
	}
	return nil
}

// --- User Manager v6 & v7 Snapshot ---

type UMUser struct {
	ID            string
	Name          string
	Password      string
	FirstName     string
	LastName      string
	FullName      string
	Phone         string
	Location      string
	Comment       string
	Profile       string
	Disabled      bool
	UptimeUsed    string
	DownloadUsed  int64
	UploadUsed    int64
	TransferLimit int64
	UptimeLimit   string
	RateLimit     string
	Price         float64
	Validity             string
	EndTime              string
	EndTimeAuthoritative bool
	State                string // "active" | "expired" | "disabled"
	Online               bool
	FramedIP             string
}

type UMProfile struct {
	Name          string
	Validity      string
	Price         float64
	RateLimit     string
	TransferLimit int64
	UptimeLimit   string
}

type UMSnapshot struct {
	Version       string // "v7" | "v6"
	Identity      string
	BoardName     string
	ROSVersion    string
	CPULoad       float64
	MemPct        float64
	UptimeSec     int64
	Users         []UMUser
	Profiles      map[string]UMProfile
	ActiveCount   int
}

type CommentMeta struct {
	FullName string
	Phone    string
	Location string
	Comment  string
}

var standalonePhoneRe = regexp.MustCompile(`\+?\d[\d\s-]{8,15}\d`)
var cleanSepRe = regexp.MustCompile(`[-–|]+`)

// ParseV7UserComment matches src/lib/usermanMeta.ts parseV7UserComment exactly.
func ParseV7UserComment(rawComment string) CommentMeta {
	raw := strings.TrimSpace(rawComment)
	if raw == "" {
		return CommentMeta{}
	}
	if !strings.Contains(raw, "TEL:") && !strings.Contains(raw, "LOC:") && !strings.Contains(raw, "NOTE:") {
		m := standalonePhoneRe.FindString(raw)
		phone := ""
		cleanedName := raw
		if m != "" {
			phone = strings.NewReplacer(" ", "", "-", "").Replace(m)
			cleanedName = strings.TrimSpace(cleanSepRe.ReplaceAllString(strings.Replace(raw, m, "", 1), " "))
		}
		return CommentMeta{FullName: cleanedName, Phone: phone, Comment: raw}
	}

	var meta CommentMeta
	for _, seg := range strings.Split(raw, "|") {
		seg = strings.TrimSpace(seg)
		if seg == "" {
			continue
		}
		switch {
		case strings.HasPrefix(seg, "TEL:"):
			meta.Phone = strings.TrimSpace(seg[4:])
		case strings.HasPrefix(seg, "LOC:"):
			meta.Location = strings.TrimSpace(seg[4:])
		case strings.HasPrefix(seg, "NOTE:"):
			meta.Comment = strings.TrimSpace(seg[5:])
		case meta.FullName == "":
			meta.FullName = seg
		default:
			if meta.Comment != "" {
				meta.Comment += " - " + seg
			} else {
				meta.Comment = seg
			}
		}
	}
	return meta
}

// DetectUserManVersion detects v7 vs v6 over an existing Binary API session.
func (s *Session) DetectUserManVersion(preferred string) (string, error) {
	if preferred == "v7" || preferred == "auto" || preferred == "" {
		if _, err := s.Command([]string{"/user-manager/user/print", "=count-only="}, 10*time.Second); err == nil {
			return "v7", nil
		} else if preferred == "v7" {
			return "", err
		}
	}
	if _, err := s.Command([]string{"/tool/user-manager/user/print", "=count-only="}, 10*time.Second); err == nil {
		return "v6", nil
	} else if preferred == "v6" {
		return "", err
	}
	return "", errors.New("لم يتم العثور على حزمة User Manager (لا v7 ولا v6) على هذا الميكروتيك")
}

// FetchUserManSnapshot pulls Router identity/resource + full User Manager users, profiles, limitations, and active sessions over a single TCP session.
func (s *Session) FetchUserManSnapshot(preferredVersion string) (*UMSnapshot, error) {
	snap := &UMSnapshot{
		Profiles: make(map[string]UMProfile),
	}

	if idRows, err := s.Command([]string{"/system/identity/print"}, 6*time.Second); err == nil && len(idRows) > 0 {
		snap.Identity = idRows[0]["name"]
	}
	if resRows, err := s.Command([]string{"/system/resource/print"}, 6*time.Second); err == nil && len(resRows) > 0 {
		r := resRows[0]
		snap.BoardName = r["board-name"]
		snap.ROSVersion = r["version"]
		snap.CPULoad = ParseFloat(r["cpu-load"], 0)
		snap.UptimeSec = ParseUptimeSeconds(r["uptime"])
		totalMem := ParseFloat(r["total-memory"], 0)
		freeMem := ParseFloat(r["free-memory"], 0)
		if totalMem > 0 && totalMem >= freeMem {
			snap.MemPct = ((totalMem - freeMem) / totalMem) * 100.0
		}
	}

	ver, err := s.DetectUserManVersion(preferredVersion)
	if err != nil {
		return snap, err
	}
	snap.Version = ver

	safeCmd := func(words []string, timeout time.Duration) []map[string]string {
		rows, _ := s.Command(words, timeout)
		return rows
	}

	var userRows, profileRows, userProfileRows, sessionRows, limitRows, profLimRows, paymentRows []map[string]string
	if ver == "v7" {
		userRows = safeCmd([]string{"/user-manager/user/print"}, 18*time.Second)
		profileRows = safeCmd([]string{"/user-manager/profile/print"}, 12*time.Second)
		userProfileRows = safeCmd([]string{"/user-manager/user-profile/print"}, 15*time.Second)
		sessionRows = safeCmd([]string{"/user-manager/session/print", "?active=true"}, 10*time.Second)
		limitRows = safeCmd([]string{"/user-manager/limitation/print"}, 10*time.Second)
		profLimRows = safeCmd([]string{"/user-manager/profile-limitation/print"}, 10*time.Second)
	} else {
		userRows = safeCmd([]string{"/tool/user-manager/user/print"}, 18*time.Second)
		profileRows = safeCmd([]string{"/tool/user-manager/profile/print"}, 12*time.Second)
		sessionRows = safeCmd([]string{"/tool/user-manager/session/print", "?active=true"}, 8*time.Second)
		if len(sessionRows) == 0 {
			sessionRows = safeCmd([]string{"/tool/user-manager/session/print", "?active=yes"}, 8*time.Second)
		}
		limitRows = safeCmd([]string{"/tool/user-manager/profile/limitation/print"}, 10*time.Second)
		profLimRows = safeCmd([]string{"/tool/user-manager/profile/profile-limitation/print"}, 10*time.Second)
		paymentRows = safeCmd([]string{"/tool/user-manager/payment/print"}, 5*time.Second)
	}

	type limInfo struct {
		transferLimit int64
		uptimeLimit   string
		rateLimit     string
	}
	limByName := make(map[string]limInfo, len(limitRows))
	for _, l := range limitRows {
		name := l["name"]
		if name == "" {
			continue
		}
		rx := firstNonEmpty(l["rate-limit-rx"], l["rate-limit"])
		tx := l["rate-limit-tx"]
		rate := ""
		if rx != "" || tx != "" {
			if rx == "" {
				rx = "0"
			}
			if tx == "" {
				tx = "0"
			}
			rate = rx + "/" + tx
		}
		transfer := ParseInt64(l["transfer-limit"], 0)
		if transfer == 0 {
			transfer = ParseInt64(l["download-limit"], 0)
		}
		limByName[name] = limInfo{
			transferLimit: transfer,
			uptimeLimit:   l["uptime-limit"],
			rateLimit:     rate,
		}
	}

	limNameByProfile := make(map[string]string, len(profLimRows))
	for _, pl := range profLimRows {
		p, l := pl["profile"], pl["limitation"]
		if p != "" && l != "" {
			limNameByProfile[p] = l
		}
	}

	profilesLower := make(map[string]UMProfile, len(profileRows))
	for _, p := range profileRows {
		pname := strings.TrimSpace(p["name"])
		if pname == "" {
			continue
		}
		linkedLim := firstNonEmpty(limNameByProfile[pname], p["limitation"], pname)
		lim := limByName[linkedLim]
		prof := UMProfile{
			Name:          pname,
			Validity:      firstNonEmpty(p["validity"], p["validity-time"], "unlimited"),
			Price:         ParseFloat(p["price"], 0),
			RateLimit:     firstNonEmpty(p["rate-limit"], lim.rateLimit),
			TransferLimit: lim.transferLimit,
			UptimeLimit:   lim.uptimeLimit,
		}
		snap.Profiles[pname] = prof
		profilesLower[strings.ToLower(pname)] = prof
	}

	v7ByUser := selectBestV7UserProfiles(userProfileRows, profilesLower)
	latestV6PayByUser := make(map[string]time.Time)
	if ver == "v6" {
		for _, pr := range paymentRows {
			uKey := strings.ToLower(strings.TrimSpace(firstNonEmpty(pr["user"], pr["username"])))
			if uKey == "" {
				continue
			}
			rawTs := strings.TrimSpace(firstNonEmpty(pr["trans-end"], pr["trans-start"], pr["time"]))
			if rawTs == "" {
				continue
			}
			if ts, ok := ParseRouterOSTime(rawTs); ok {
				if prev, exists := latestV6PayByUser[uKey]; !exists || ts.After(prev) {
					latestV6PayByUser[uKey] = ts
				}
			}
		}
	}

	activeIPByUser := make(map[string]string)
	activeUserSet := make(map[string]bool)
	for _, sr := range sessionRows {
		u := strings.ToLower(strings.TrimSpace(sr["user"]))
		if u == "" {
			continue
		}
		isAct := ParseBool(sr["active"]) || strings.TrimSpace(sr["ended"]) == ""
		if isAct {
			activeUserSet[u] = true
			ip := firstNonEmpty(sr["user-ip"], sr["framed-ip-address"])
			if ip != "" {
				activeIPByUser[u] = ip
			}
		}
	}
	snap.ActiveCount = len(activeUserSet)

	snap.Users = make([]UMUser, 0, len(userRows))
	for idx, u := range userRows {
		name := strings.TrimSpace(firstNonEmpty(u["name"], u["username"]))
		if name == "" {
			continue
		}
		disabled := ParseBool(u["disabled"])
		lowerName := strings.ToLower(name)
		v7p := v7ByUser[lowerName]
		assignedProf := strings.TrimSpace(firstNonEmpty(v7p.profile, u["actual-profile"], u["profile"], u["group"], "default"))
		profObj, foundProf := snap.Profiles[assignedProf]
		if !foundProf {
			profObj = profilesLower[strings.ToLower(assignedProf)]
		}

		firstName := strings.TrimSpace(u["first-name"])
		lastName := strings.TrimSpace(u["last-name"])
		rawComment := strings.TrimSpace(u["comment"])
		parsedMeta := ParseV7UserComment(rawComment)

		fullName := strings.TrimSpace(strings.TrimSpace(firstName + " " + lastName))
		if fullName == "" {
			fullName = firstNonEmpty(strings.TrimSpace(u["full-name"]), parsedMeta.FullName, rawComment, name)
		}
		phone := firstNonEmpty(strings.TrimSpace(u["phone"]), parsedMeta.Phone)
		location := firstNonEmpty(strings.TrimSpace(u["location"]), parsedMeta.Location)
		comment := rawComment
		if strings.Contains(rawComment, "TEL:") || strings.Contains(rawComment, "LOC:") || strings.Contains(rawComment, "NOTE:") {
			comment = parsedMeta.Comment
		}

		endTime := resolveRosEndTime(u, v7p.endTime)
		if endTime == "" && ver == "v6" {
			if payTs, hasPay := latestV6PayByUser[lowerName]; hasPay {
				actualProf := strings.TrimSpace(firstNonEmpty(u["actual-profile"], u["profile"]))
				effVal := strings.TrimSpace(firstNonEmpty(profObj.Validity, profObj.UptimeLimit))
				if actualProf != "" && effVal != "" && !isUnlimitedLiteral(effVal) {
					if d := ParseValidityDuration(effVal); d > 0 {
						endTime = inCairo(payTs.Add(d)).Format("2006-01-02 15:04:05")
					}
				}
			}
		}
		stateRaw := strings.ToLower(v7p.state)
		state := "active"
		if disabled {
			state = "disabled"
		} else if strings.Contains(stateRaw, "used") || strings.Contains(stateRaw, "expired") {
			state = "expired"
		}

		id := u[".id"]
		if id == "" {
			id = fmt.Sprintf("umu-%d", idx)
		}

		snap.Users = append(snap.Users, UMUser{
			ID:                   id,
			Name:                 name,
			Password:             u["password"],
			FirstName:            firstName,
			LastName:             lastName,
			FullName:             fullName,
			Phone:                phone,
			Location:             location,
			Comment:              comment,
			Profile:              assignedProf,
			Disabled:             disabled,
			UptimeUsed:           firstNonEmpty(u["uptime-used"], "0s"),
			DownloadUsed:         ParseInt64(u["download-used"], 0),
			UploadUsed:           ParseInt64(u["upload-used"], 0),
			TransferLimit:        profObj.TransferLimit,
			UptimeLimit:          firstNonEmpty(profObj.UptimeLimit, profObj.Validity),
			RateLimit:            profObj.RateLimit,
			Price:                profObj.Price,
			Validity:             profObj.Validity,
			EndTime:              endTime,
			EndTimeAuthoritative: ver == "v7" || endTime != "",
			State:                state,
			Online:               activeUserSet[lowerName],
			FramedIP:             activeIPByUser[lowerName],
		})
	}

	return snap, nil
}

type v7UP struct {
	profile   string
	state     string
	endTime   string
	startTime string
}

// selectBestV7UserProfiles picks each user's active profile/state while aggregating the furthest
// combined endTime across stacked non-used profiles (plus queued waiting profiles whose end-time
// has not yet been stamped, anchored strictly to a real active end-time — never fabricated from now).
func selectBestV7UserProfiles(rows []map[string]string, profilesLower map[string]UMProfile) map[string]v7UP {
	byUserRows := make(map[string][]v7UP, len(rows))
	for _, up := range rows {
		uKey := strings.ToLower(strings.TrimSpace(up["user"]))
		p := strings.TrimSpace(up["profile"])
		if uKey == "" || p == "" {
			continue
		}
		byUserRows[uKey] = append(byUserRows[uKey], v7UP{
			profile:   p,
			state:     strings.TrimSpace(up["state"]),
			endTime:   strings.TrimSpace(firstNonEmpty(up["end-time"], up["till-time"])),
			startTime: strings.TrimSpace(up["start-time"]),
		})
	}

	scoreV7UP := func(st, et string) int {
		s := strings.ToLower(strings.TrimSpace(st))
		score := 30
		switch {
		case s == "running-active":
			score = 100
		case s == "running" || s == "active":
			score = 80
		case s == "waiting":
			score = 50
		case strings.Contains(s, "used") || strings.Contains(s, "expired"):
			score = 10
		}
		if _, ok := ParseRouterOSTime(et); ok {
			score += 20
		} else if isUnlimitedLiteral(et) {
			score += 5
		}
		return score
	}

	out := make(map[string]v7UP, len(byUserRows))
	for uKey, list := range byUserRows {
		best := list[0]
		bestScore := scoreV7UP(best.state, best.endTime)
		for _, cand := range list[1:] {
			candScore := scoreV7UP(cand.state, cand.endTime)
			if candScore > bestScore {
				best = cand
				bestScore = candScore
			} else if candScore == bestScore {
				candTs, candOk := ParseRouterOSTime(cand.endTime)
				prevTs, prevOk := ParseRouterOSTime(best.endTime)
				if candOk && (!prevOk || !candTs.Before(prevTs)) {
					best = cand
					bestScore = candScore
				}
			}
		}

		// Compute furthest combined expiry across non-used/non-expired stacked rows
		var maxActiveEnd time.Time
		hasMaxActive := false
		sawActiveUnlim := false
		var queuedWaitingDur time.Duration
		var maxHistoricalEnd time.Time
		hasMaxHistorical := false

		for _, r := range list {
			stLower := strings.ToLower(r.state)
			isUsedOrExpired := strings.Contains(stLower, "used") || strings.Contains(stLower, "expired")
			ts, hasTs := ParseRouterOSTime(r.endTime)
			isUnlim := isUnlimitedLiteral(r.endTime)

			if isUsedOrExpired {
				if hasTs && (!hasMaxHistorical || ts.After(maxHistoricalEnd)) {
					maxHistoricalEnd = ts
					hasMaxHistorical = true
				}
				continue
			}

			if isUnlim {
				sawActiveUnlim = true
			} else if hasTs {
				if !hasMaxActive || ts.After(maxActiveEnd) {
					maxActiveEnd = ts
					hasMaxActive = true
				}
			} else if stLower == "waiting" && profilesLower != nil {
				if prof, ok := profilesLower[strings.ToLower(r.profile)]; ok {
					effVal := pickEffectiveValidity(prof.Validity, prof.UptimeLimit)
					if isUnlimitedLiteral(effVal) {
						sawActiveUnlim = true
					} else if d := ParseValidityDuration(effVal); d > 0 {
						queuedWaitingDur += d
					}
				}
			}
		}

		combinedEnd := best.endTime
		if sawActiveUnlim {
			combinedEnd = "unlimited"
		} else if hasMaxActive {
			finalEnd := maxActiveEnd
			if queuedWaitingDur > 0 {
				finalEnd = finalEnd.Add(queuedWaitingDur)
			}
			combinedEnd = inCairo(finalEnd).Format("2006-01-02 15:04:05")
		} else if hasMaxHistorical {
			combinedEnd = inCairo(maxHistoricalEnd).Format("2006-01-02 15:04:05")
		}

		best.endTime = combinedEnd
		out[uKey] = best
	}

	return out
}

var rosDurUnitRe = regexp.MustCompile(`(?i)(\d+)\s*(w|d|h|m|s)`)

var (
	cairoLoadedLoc, _ = time.LoadLocation("Africa/Cairo")
	cairoEET          = time.FixedZone("EET", 2*3600)
	cairoEEST         = time.FixedZone("EEST", 3*3600)
)

func lastWeekdayOfMonth(year int, month time.Month, wd time.Weekday) int {
	last := time.Date(year, month+1, 0, 0, 0, 0, 0, time.UTC)
	diff := (int(last.Weekday()) - int(wd) + 7) % 7
	return last.Day() - diff
}

// cairoLocationAt returns Africa/Cairo with DST awareness even on minimal OpenWrt builds lacking tzdata.
// Egypt Law No. 24 of 2023 observes DST (UTC+3) from the last Friday of April 00:00 EET
// through the last Thursday of October 24:00 EEST.
func cairoLocationAt(t time.Time) *time.Location {
	if cairoLoadedLoc != nil {
		return cairoLoadedLoc
	}
	utc := t.UTC()
	year := utc.Year()
	if year >= 2023 {
		dstStart := time.Date(year, time.April, lastWeekdayOfMonth(year, time.April, time.Friday), 0, 0, 0, 0, cairoEET)
		dstEnd := time.Date(year, time.October, lastWeekdayOfMonth(year, time.October, time.Thursday)+1, 0, 0, 0, 0, cairoEEST)
		if !utc.Before(dstStart.UTC()) && utc.Before(dstEnd.UTC()) {
			return cairoEEST
		}
	}
	return cairoEET
}

func inCairo(t time.Time) time.Time {
	return t.In(cairoLocationAt(t))
}

func pickEffectiveValidity(candidates ...string) string {
	unlimitedFallback := ""
	for _, raw := range candidates {
		clean := strings.TrimSpace(raw)
		if clean == "" {
			continue
		}
		lower := strings.ToLower(clean)
		if lower == "none" || clean == "غير محدد" || lower == "0s" || lower == "0" || lower == "00:00:00" {
			continue
		}
		if lower == "unlimited" || lower == "never" || lower == "infinity" {
			if unlimitedFallback == "" {
				unlimitedFallback = clean
			}
			continue
		}
		return clean
	}
	return unlimitedFallback
}

// ParseValidityDuration parses RouterOS duration strings (e.g. "4w2d", "30d", "1d12h") into a time.Duration.
func ParseValidityDuration(raw string) time.Duration {
	clean := strings.ToLower(strings.TrimSpace(raw))
	if clean == "" || clean == "unlimited" || clean == "none" || clean == "0s" || clean == "0" {
		return 0
	}
	var total time.Duration
	for _, m := range rosDurUnitRe.FindAllStringSubmatch(clean, -1) {
		val := ParseInt64(m[1], 0)
		switch strings.ToLower(m[2]) {
		case "w":
			total += time.Duration(val) * 7 * 24 * time.Hour
		case "d":
			total += time.Duration(val) * 24 * time.Hour
		case "h":
			total += time.Duration(val) * time.Hour
		case "m":
			total += time.Duration(val) * time.Minute
		case "s":
			total += time.Duration(val) * time.Second
		}
	}
	return total
}

// ParseRouterOSTime parses RouterOS v6 ("dec/28/2026 14:30:00") and v7 ("2026-12-01 10:00:00") timestamps.
func ParseRouterOSTime(raw string) (time.Time, bool) {
	clean := strings.TrimSpace(raw)
	if clean == "" {
		return time.Time{}, false
	}
	lower := strings.ToLower(clean)
	switch lower {
	case "unlimited", "none", "never", "not known", "unknown", "not set", "n/a", "-", "—":
		return time.Time{}, false
	}
	layouts := []string{
		"2006-01-02 15:04:05",
		"2006-01-02 15:04",
		"2006-01-02",
		"2006.01.02 15:04:05",
		"2006.01.02 15:04",
		"2006.01.02",
		"Jan/02/2006 15:04:05",
		"Jan/2/2006 15:04:05",
		"Jan/02/2006 15:04",
		"Jan/2/2006 15:04",
		"Jan/02/2006",
		"Jan/2/2006",
		"Jan 02 2006 15:04:05",
		"Jan 2 2006 15:04:05",
		"Jan 02 2006 15:04",
		"Jan 02 2006",
		"02 Jan 2006 15:04:05",
		"2 Jan 2006 15:04:05",
		"02 Jan 2006 15:04",
		"02 Jan 2006",
		"02/01/2006 15:04:05",
		"02/01/2006 15:04",
		"02/01/2006",
		"02.01.2006 15:04:05",
		"02.01.2006 15:04",
		"02.01.2006",
		time.RFC3339,
	}
	// Title-case ASCII words so lowercase month names like "dec/28/2026" or "02 jan 2027" match Go's "Jan" layout
	var tb strings.Builder
	tb.Grow(len(clean))
	prevAlpha := false
	for i := 0; i < len(clean); i++ {
		ch := clean[i]
		isAlpha := (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')
		if isAlpha {
			if !prevAlpha && ch >= 'a' && ch <= 'z' {
				tb.WriteByte(ch - 32)
			} else if prevAlpha && ch >= 'A' && ch <= 'Z' {
				tb.WriteByte(ch + 32)
			} else {
				tb.WriteByte(ch)
			}
		} else {
			tb.WriteByte(ch)
		}
		prevAlpha = isAlpha
	}
	title := tb.String()

	for _, layout := range layouts {
		if layout == time.RFC3339 {
			if t, err := time.Parse(layout, clean); err == nil {
				return inCairo(t), true
			}
			continue
		}
		for _, cand := range []string{title, clean} {
			if probe, err := time.Parse(layout, cand); err == nil {
				loc := cairoLocationAt(probe)
				if t, err2 := time.ParseInLocation(layout, cand, loc); err2 == nil {
					return t, true
				}
			}
		}
	}
	return time.Time{}, false
}

// ComputeEndTimeFromValidity computes a formatted expiry timestamp ("YYYY-MM-DD HH:mm") from a RouterOS validity string.
func ComputeEndTimeFromValidity(validity string, from time.Time) string {
	d := ParseValidityDuration(validity)
	if d <= 0 {
		return ""
	}
	return inCairo(from.Add(d)).Format("2006-01-02 15:04")
}

// resolveRosEndTime reads package expiry strictly from direct MikroTik User Manager date fields
// (prioritizing `till-time` / `credit-till-time`, then RouterOS v7 `user-profile.end-time`, then
// direct end/expiry fields). It never estimates dates from `left-time`, `start-time`, or payments.
func resolveRosEndTime(u map[string]string, v7End string) string {
	direct := []string{
		u["till-time"],
		u["credit-till-time"],
		v7End,
		u["actual-profile-end-time"],
		u["active-profile-end-time"],
		u["profile-end-time"],
		u["end-time"],
		u["valid-until"],
		u["valid-till"],
		u["expire-time"],
		u["expires-at"],
	}
	sawUnlimited := false
	for _, c := range direct {
		c = strings.TrimSpace(c)
		if c == "" {
			continue
		}
		if isUnlimitedLiteral(c) {
			sawUnlimited = true
			continue
		}
		if t, ok := ParseRouterOSTime(c); ok {
			return inCairo(t).Format("2006-01-02 15:04:05")
		}
	}
	if sawUnlimited {
		return "unlimited"
	}
	return ""
}

// --- Device Telemetry & Active Network Clients ---

type RouterTelemetry struct {
	Identity      string
	CPULoad       float64
	MemPct        float64
	TempC         *float64
	UptimeSec     int64
	TotalRxBytes  int64
	TotalTxBytes  int64
	ClientsOnline int
	Clients       []OnlineClient
}

type OnlineClient struct {
	ID        string
	Name      string
	Kind      string // "pppoe" | "hotspot" | "wireless"
	IP        string
	MAC       string
	Profile   string
	Uptime    string
	SignalDbm *float64
	CCQ       *float64
	Online    bool
	Disabled  bool
	RxBytes   int64
	TxBytes   int64
}

var nonIDCharsRe = regexp.MustCompile(`[^a-zA-Z0-9_-]+`)

func sanitizeDocID(s string) string {
	out := strings.Trim(nonIDCharsRe.ReplaceAllString(s, "_"), "_")
	if out == "" {
		return "client"
	}
	if len(out) > 96 {
		out = out[:96]
	}
	return out
}

func (s *Session) FetchRouterTelemetry(deviceID string) (*RouterTelemetry, error) {
	t := &RouterTelemetry{}

	if idRows, err := s.Command([]string{"/system/identity/print"}, 5*time.Second); err == nil && len(idRows) > 0 {
		t.Identity = idRows[0]["name"]
	}
	resRows, err := s.Command([]string{"/system/resource/print"}, 6*time.Second)
	if err != nil {
		return nil, err
	}
	if len(resRows) > 0 {
		r := resRows[0]
		t.CPULoad = ParseFloat(r["cpu-load"], 0)
		t.UptimeSec = ParseUptimeSeconds(r["uptime"])
		totalMem := ParseFloat(r["total-memory"], 0)
		freeMem := ParseFloat(r["free-memory"], 0)
		if totalMem > 0 && totalMem >= freeMem {
			t.MemPct = ((totalMem - freeMem) / totalMem) * 100.0
		}
	}

	if hRows, err := s.Command([]string{"/system/health/print"}, 4*time.Second); err == nil {
		for _, hr := range hRows {
			if v, ok := hr["temperature"]; ok && v != "" {
				val := ParseFloat(v, 0)
				t.TempC = &val
				break
			}
			if strings.Contains(strings.ToLower(hr["name"]), "temp") && hr["value"] != "" {
				val := ParseFloat(hr["value"], 0)
				t.TempC = &val
				break
			}
		}
	}

	if ifRows, err := s.Command([]string{"/interface/print"}, 6*time.Second); err == nil {
		for _, ir := range ifRows {
			if ParseBool(ir["running"]) && !ParseBool(ir["disabled"]) {
				t.TotalRxBytes += ParseInt64(ir["rx-byte"], 0)
				t.TotalTxBytes += ParseInt64(ir["tx-byte"], 0)
			}
		}
	}

	// PPPoE secrets -> profile lookup
	secretProfile := make(map[string]string)
	if secRows, err := s.Command([]string{"/ppp/secret/print"}, 6*time.Second); err == nil {
		for _, sr := range secRows {
			if sr["name"] != "" {
				secretProfile[sr["name"]] = sr["profile"]
			}
		}
	}

	if pppRows, err := s.Command([]string{"/ppp/active/print"}, 6*time.Second); err == nil {
		for _, pr := range pppRows {
			name := strings.TrimSpace(pr["name"])
			if name == "" {
				continue
			}
			t.Clients = append(t.Clients, OnlineClient{
				ID:      sanitizeDocID(deviceID + "_pppoe_" + name),
				Name:    name,
				Kind:    "pppoe",
				IP:      pr["address"],
				MAC:     strings.ToUpper(pr["caller-id"]),
				Profile: firstNonEmpty(secretProfile[name], pr["service"], "pppoe"),
				Uptime:  firstNonEmpty(pr["uptime"], "0s"),
				Online:  true,
			})
		}
	}

	if hsRows, err := s.Command([]string{"/ip/hotspot/active/print"}, 6*time.Second); err == nil {
		for _, hr := range hsRows {
			user := strings.TrimSpace(hr["user"])
			if user == "" {
				continue
			}
			t.Clients = append(t.Clients, OnlineClient{
				ID:      sanitizeDocID(deviceID + "_hs_" + user),
				Name:    user,
				Kind:    "hotspot",
				IP:      hr["address"],
				MAC:     strings.ToUpper(hr["mac-address"]),
				Profile: firstNonEmpty(hr["server"], "hotspot"),
				Uptime:  firstNonEmpty(hr["uptime"], "0s"),
				Online:  true,
				RxBytes: ParseInt64(hr["bytes-in"], 0),
				TxBytes: ParseInt64(hr["bytes-out"], 0),
			})
		}
	}

	// Legacy wireless + RouterOS v7 wifiwave2
	for _, path := range []string{"/interface/wireless/registration-table/print", "/interface/wifi/registration-table/print"} {
		if wRows, err := s.Command([]string{path}, 5*time.Second); err == nil {
			for _, wr := range wRows {
				mac := strings.ToUpper(strings.TrimSpace(wr["mac-address"]))
				if mac == "" {
					continue
				}
				var sigPtr, ccqPtr *float64
				if sigRaw := firstNonEmpty(wr["signal-strength"], wr["signal"]); sigRaw != "" {
					v := ParseFloat(sigRaw, 0)
					sigPtr = &v
				}
				if ccqRaw := wr["tx-ccq"]; ccqRaw != "" {
					v := ParseFloat(ccqRaw, 0)
					ccqPtr = &v
				}
				t.Clients = append(t.Clients, OnlineClient{
					ID:        sanitizeDocID(deviceID + "_wlan_" + mac),
					Name:      firstNonEmpty(strings.TrimSpace(wr["comment"]), mac),
					Kind:      "wireless",
					IP:        firstNonEmpty(wr["last-ip"], ""),
					MAC:       mac,
					Profile:   firstNonEmpty(wr["interface"], "wlan"),
					Uptime:    firstNonEmpty(wr["uptime"], "0s"),
					SignalDbm: sigPtr,
					CCQ:       ccqPtr,
					Online:    true,
				})
			}
		}
	}

	t.ClientsOnline = len(t.Clients)
	return t, nil
}

// DisconnectSubscriberSessions immediately closes active PPPoE, Hotspot, Hotspot cookies, and User Manager (v6/v7) sessions for a username.
func (s *Session) DisconnectSubscriberSessions(preferredVersion, username string) int {
	clean := strings.TrimSpace(username)
	if clean == "" {
		return 0
	}
	removed := 0

	// 1. PPPoE active sessions
	if rows, err := s.Command([]string{"/ppp/active/print"}, 6*time.Second); err == nil {
		for _, r := range rows {
			if strings.EqualFold(strings.TrimSpace(r["name"]), clean) && r[".id"] != "" {
				if _, err := s.Command([]string{"/ppp/active/remove", "=.id=" + r[".id"]}, 5*time.Second); err == nil {
					removed++
				}
			}
		}
	}

	// 2. Hotspot active sessions
	if rows, err := s.Command([]string{"/ip/hotspot/active/print"}, 6*time.Second); err == nil {
		for _, r := range rows {
			if strings.EqualFold(strings.TrimSpace(r["user"]), clean) && r[".id"] != "" {
				if _, err := s.Command([]string{"/ip/hotspot/active/remove", "=.id=" + r[".id"]}, 5*time.Second); err == nil {
					removed++
				}
			}
		}
	}

	// 3. Hotspot cookies (prevents home devices from silently auto-relogging via MAC/HTTP cookie)
	if rows, err := s.Command([]string{"/ip/hotspot/cookie/print"}, 5*time.Second); err == nil {
		for _, r := range rows {
			if strings.EqualFold(strings.TrimSpace(r["user"]), clean) && r[".id"] != "" {
				_, _ = s.Command([]string{"/ip/hotspot/cookie/remove", "=.id=" + r[".id"]}, 4*time.Second)
			}
		}
	}

	// 4. User Manager v7 / v6 active accounting sessions
	if ver, err := s.DetectUserManVersion(preferredVersion); err == nil {
		if ver == "v7" {
			if rows, err := s.Command([]string{"/user-manager/session/print", "?active=true"}, 8*time.Second); err == nil {
				for _, r := range rows {
					sid := r[".id"]
					isAct := ParseBool(r["active"]) || strings.TrimSpace(r["ended"]) == ""
					if sid != "" && isAct && strings.EqualFold(strings.TrimSpace(r["user"]), clean) {
						if _, err := s.Command([]string{"/user-manager/session/close-session", "=.id=" + sid}, 5*time.Second); err != nil {
							_, _ = s.Command([]string{"/user-manager/session/remove", "=.id=" + sid}, 5*time.Second)
						}
						removed++
					}
				}
			}
		} else {
			rows, err := s.Command([]string{"/tool/user-manager/session/print", "?active=true"}, 6*time.Second)
			if err != nil || len(rows) == 0 {
				rows, _ = s.Command([]string{"/tool/user-manager/session/print", "?active=yes"}, 6*time.Second)
			}
			for _, r := range rows {
				sid := r[".id"]
				isAct := ParseBool(r["active"]) || strings.TrimSpace(r["ended"]) == ""
				if sid != "" && isAct && strings.EqualFold(strings.TrimSpace(r["user"]), clean) {
					if _, err := s.Command([]string{"/tool/user-manager/session/close-session", "=numbers=" + sid}, 5*time.Second); err != nil {
						_, _ = s.Command([]string{"/tool/user-manager/session/close-session", "=.id=" + sid}, 5*time.Second)
					}
					removed++
				}
			}
		}
	}

	return removed
}

// ToggleSubscriberPackage enables or disables a subscriber in User Manager (v7/v6) + matching PPP/Hotspot accounts,
// and immediately closes all active sessions when pausing (pause == true).
func (s *Session) ToggleSubscriberPackage(preferredVersion, username string, pause bool) (kicked int, err error) {
	clean := strings.TrimSpace(username)
	if clean == "" {
		return 0, errors.New("اسم المستخدم للمشترك غير محدد")
	}

	disStr := "no"
	if pause {
		disStr = "yes"
	}

	matchedRecords := 0

	// 1. User Manager v7 / v6
	if ver, detErr := s.DetectUserManVersion(preferredVersion); detErr == nil {
		umPrint := "/tool/user-manager/user/print"
		umSet := "/tool/user-manager/user/set"
		if ver == "v7" {
			umPrint = "/user-manager/user/print"
			umSet = "/user-manager/user/set"
		}
		if rows, cmdErr := s.Command([]string{umPrint}, 14*time.Second); cmdErr == nil {
			for _, r := range rows {
				uName := strings.TrimSpace(firstNonEmpty(r["name"], r["username"]))
				if !strings.EqualFold(uName, clean) {
					continue
				}
				id := r[".id"]
				if id != "" {
					if _, setErr := s.Command([]string{umSet, "=.id=" + id, "=disabled=" + disStr}, 8*time.Second); setErr == nil {
						matchedRecords++
						continue
					}
				}
				if ver == "v6" {
					if _, setErr := s.Command([]string{umSet, "=numbers=" + uName, "=disabled=" + disStr}, 8*time.Second); setErr == nil {
						matchedRecords++
					}
				}
			}
		}
	}

	// 2. Local PPPoE secret (if router also keeps a local PPP secret for this username)
	if rows, cmdErr := s.Command([]string{"/ppp/secret/print"}, 8*time.Second); cmdErr == nil {
		for _, r := range rows {
			if strings.EqualFold(strings.TrimSpace(r["name"]), clean) && r[".id"] != "" {
				if _, setErr := s.Command([]string{"/ppp/secret/set", "=.id=" + r[".id"], "=disabled=" + disStr}, 6*time.Second); setErr == nil {
					matchedRecords++
				}
			}
		}
	}

	// 3. Local Hotspot user (if present)
	if rows, cmdErr := s.Command([]string{"/ip/hotspot/user/print"}, 6*time.Second); cmdErr == nil {
		for _, r := range rows {
			uName := strings.TrimSpace(r["name"])
			if uName != "default-trial" && strings.EqualFold(uName, clean) && r[".id"] != "" {
				if _, setErr := s.Command([]string{"/ip/hotspot/user/set", "=.id=" + r[".id"], "=disabled=" + disStr}, 6*time.Second); setErr == nil {
					matchedRecords++
				}
			}
		}
	}

	if matchedRecords == 0 {
		return 0, fmt.Errorf("لم يُعثر على حساب المشترك (%s) داخل اليوزر مانجر بالميكروتيك", clean)
	}

	if pause {
		kicked = s.DisconnectSubscriberSessions(preferredVersion, clean)
	}
	return kicked, nil
}

// RenewSubscriberPackage resets counters, enables the subscriber, assigns/activates the requested profile
// on RouterOS v7 or v6 User Manager (plus matching local PPP/Hotspot entries), and kicks active sessions
// so the fresh quota begins metering from 0 bytes immediately.
func (s *Session) RenewSubscriberPackage(preferredVersion, username, newProfile string) (kicked int, err error) {
	cleanUser := strings.TrimSpace(username)
	cleanProf := strings.TrimSpace(newProfile)
	if cleanUser == "" || cleanProf == "" {
		return 0, errors.New("اسم المستخدم واسم الباقة مطلوبان للتجديد")
	}

	ver, detErr := s.DetectUserManVersion(preferredVersion)
	if detErr != nil {
		return 0, fmt.Errorf("تعذر اكتشاف إصدار اليوزر مانجر: %w", detErr)
	}

	// Pre-flight: verify the target profile actually exists in MikroTik User Manager
	// BEFORE touching subscriber profiles or resetting counters!
	profPrintPath := "/tool/user-manager/profile/print"
	if ver == "v7" {
		profPrintPath = "/user-manager/profile/print"
	}
	profRows, profErr := s.Command([]string{profPrintPath}, 10*time.Second)
	if profErr != nil {
		return 0, fmt.Errorf("تعذر قراءة قائمة الباقات من الميكروتيك للتحقق قبل التجديد — تم إيقاف العملية للحفاظ على باقة المشترك الحالية: %w", profErr)
	}
	if len(profRows) == 0 {
		return 0, fmt.Errorf("لا توجد باقات معرّفة في اليوزر مانجر بالميكروتيك (تعذر التحقق من «%s») — تم إيقاف التجديد للحفاظ على باقة المشترك", cleanProf)
	}
	resolvedProf := ""
	profOwner := ""
	for _, pr := range profRows {
		pName := strings.TrimSpace(pr["name"])
		if pName != "" && strings.EqualFold(pName, cleanProf) {
			resolvedProf = pName
			profOwner = strings.TrimSpace(pr["owner"])
			break
		}
	}
	if resolvedProf == "" {
		for _, pr := range profRows {
			pName := strings.TrimSpace(pr["name"])
			pDisp := strings.TrimSpace(pr["name-for-users"])
			if pName != "" && pDisp != "" && strings.EqualFold(pDisp, cleanProf) {
				resolvedProf = pName
				profOwner = strings.TrimSpace(pr["owner"])
				break
			}
		}
	}
	if resolvedProf == "" {
		return 0, fmt.Errorf("الباقة «%s» غير موجودة في اليوزر مانجر بالميكروتيك — تم إيقاف التجديد للحفاظ على باقة المشترك الحالية", cleanProf)
	}
	cleanProf = resolvedProf

	if ver == "v7" {
		userID := ""
		actualName := cleanUser
		if rows, cmdErr := s.Command([]string{"/user-manager/user/print"}, 14*time.Second); cmdErr == nil {
			for _, r := range rows {
				uName := strings.TrimSpace(firstNonEmpty(r["name"], r["username"]))
				if strings.EqualFold(uName, cleanUser) {
					userID = r[".id"]
					actualName = uName
					break
				}
			}
		}
		if userID == "" {
			return 0, fmt.Errorf("لم يُعثر على المشترك (%s) في User Manager v7", cleanUser)
		}

		// Capture existing user-profile IDs first; add the new profile BEFORE removing old ones
		// so a mid-flight connection drop never leaves the subscriber without any profile.
		var oldUpIDs []string
		if upRows, upErr := s.Command([]string{"/user-manager/user-profile/print"}, 10*time.Second); upErr == nil {
			for _, r := range upRows {
				if strings.EqualFold(strings.TrimSpace(r["user"]), actualName) && r[".id"] != "" {
					oldUpIDs = append(oldUpIDs, r[".id"])
				}
			}
		}

		_, _ = s.Command([]string{"/user-manager/user/reset-counters", "=.id=" + userID}, 8*time.Second)
		_, _ = s.Command([]string{"/user-manager/user/set", "=.id=" + userID, "=disabled=no"}, 8*time.Second)
		if _, addErr := s.Command([]string{"/user-manager/user-profile/add", "=user=" + actualName, "=profile=" + cleanProf}, 10*time.Second); addErr != nil {
			return 0, fmt.Errorf("فشل تفعيل الباقة (%s) للمشترك (%s): %w", cleanProf, actualName, addErr)
		}
		for _, oldID := range oldUpIDs {
			_, _ = s.Command([]string{"/user-manager/user-profile/remove", "=.id=" + oldID}, 6*time.Second)
		}
	} else {
		userID := ""
		actualName := cleanUser
		userCustomer := ""
		if rows, cmdErr := s.Command([]string{"/tool/user-manager/user/print"}, 14*time.Second); cmdErr == nil {
			for _, r := range rows {
				uName := strings.TrimSpace(firstNonEmpty(r["username"], r["name"]))
				if strings.EqualFold(uName, cleanUser) {
					userID = r[".id"]
					actualName = uName
					userCustomer = strings.TrimSpace(r["customer"])
					break
				}
			}
		}
		if userID == "" {
			return 0, fmt.Errorf("لم يُعثر على المشترك (%s) في User Manager v6", cleanUser)
		}

		numTarget := userID
		if numTarget == "" {
			numTarget = actualName
		}

		// 1. Clear old/expired profiles (non-fatal if none active)
		if _, clrErr := s.Command([]string{"/tool/user-manager/user/clear-profiles", "=numbers=" + numTarget}, 8*time.Second); clrErr != nil {
			_, _ = s.Command([]string{"/tool/user-manager/user/clear-profiles", "=numbers=" + actualName}, 8*time.Second)
		}
		// 2. Reset consumption counters
		if _, rstErr := s.Command([]string{"/tool/user-manager/user/reset-counters", "=numbers=" + numTarget}, 8*time.Second); rstErr != nil {
			_, _ = s.Command([]string{"/tool/user-manager/user/reset-counters", "=numbers=" + actualName}, 8*time.Second)
		}
		// 3. Re-enable subscriber
		if _, setErr := s.Command([]string{"/tool/user-manager/user/set", "=.id=" + userID, "=disabled=no"}, 8*time.Second); setErr != nil {
			_, _ = s.Command([]string{"/tool/user-manager/user/set", "=numbers=" + actualName, "=disabled=no"}, 8*time.Second)
		}
		// 4. Create & activate new profile with real customer owner + numbers fallback + actual-profile verification
		var custCandidates []string
		addCust := func(c string) {
			c = strings.TrimSpace(c)
			if c == "" || strings.EqualFold(c, "default") {
				return
			}
			for _, ex := range custCandidates {
				if strings.EqualFold(ex, c) {
					return
				}
			}
			custCandidates = append(custCandidates, c)
		}
		addCust(userCustomer)
		addCust(profOwner)
		addCust(s.username)
		addCust("admin")

		isAllDigits := actualName != ""
		for _, ch := range actualName {
			if ch < '0' || ch > '9' {
				isAllDigits = false
				break
			}
		}
		var numbersTargets []string
		addNum := func(n string) {
			n = strings.TrimSpace(n)
			if n == "" {
				return
			}
			for _, ex := range numbersTargets {
				if ex == n {
					return
				}
			}
			numbersTargets = append(numbersTargets, n)
		}
		if isAllDigits {
			addNum(userID)
			addNum(actualName)
		} else {
			addNum(actualName)
			addNum(userID)
		}

		verifyActive := func() string {
			rows, err := s.Command([]string{"/tool/user-manager/user/print"}, 10*time.Second)
			if err != nil {
				return "unknown"
			}
			for _, r := range rows {
				rID := strings.TrimSpace(r[".id"])
				rName := strings.TrimSpace(firstNonEmpty(r["username"], r["name"]))
				if (userID != "" && rID == userID) || strings.EqualFold(rName, actualName) {
					if strings.TrimSpace(firstNonEmpty(r["actual-profile"], r["profile"])) != "" {
						return "verified"
					}
					return "empty"
				}
			}
			return "unknown"
		}

		tried := make(map[string]bool)
		var lastActErr error
		tryActivate := func(numVal, custVal string) bool {
			key := numVal + "::" + strings.ToLower(custVal)
			if tried[key] {
				return false
			}
			tried[key] = true
			if _, err := s.Command([]string{
				"/tool/user-manager/user/create-and-activate-profile",
				"=customer=" + custVal,
				"=numbers=" + numVal,
				"=profile=" + cleanProf,
			}, 10*time.Second); err != nil {
				lastActErr = err
				return false
			}
			st := verifyActive()
			if st == "verified" || st == "unknown" {
				return true
			}
			lastActErr = fmt.Errorf("لم يتم ربط الباقة (%s) بحساب المشترك على الميكروتيك (actual-profile فارغ)", cleanProf)
			return false
		}

		activated := false
		if len(numbersTargets) > 0 && len(custCandidates) > 0 {
			activated = tryActivate(numbersTargets[0], custCandidates[0])
		}
		if !activated {
			addCust(s.detectV6Customer())
			if rows, cErr := s.Command([]string{"/tool/user-manager/customer/print"}, 6*time.Second); cErr == nil {
				for _, r := range rows {
					addCust(firstNonEmpty(r["login"], r["name"]))
				}
			}
			for _, custVal := range custCandidates {
				if activated {
					break
				}
				for _, numVal := range numbersTargets {
					if tryActivate(numVal, custVal) {
						activated = true
						break
					}
				}
			}
		}
		if !activated {
			if lastActErr != nil {
				return 0, fmt.Errorf("فشل تفعيل الباقة (%s) للمشترك (%s): %w", cleanProf, actualName, lastActErr)
			}
			return 0, fmt.Errorf("فشل تفعيل الباقة (%s) للمشترك (%s) — تحقق من مالك الباقة (customer)", cleanProf, actualName)
		}
	}

	// Ensure matching local PPPoE secret & Hotspot user are enabled as well
	if rows, cmdErr := s.Command([]string{"/ppp/secret/print"}, 8*time.Second); cmdErr == nil {
		for _, r := range rows {
			if strings.EqualFold(strings.TrimSpace(r["name"]), cleanUser) && r[".id"] != "" {
				_, _ = s.Command([]string{"/ppp/secret/set", "=.id=" + r[".id"], "=disabled=no"}, 6*time.Second)
			}
		}
	}
	if rows, cmdErr := s.Command([]string{"/ip/hotspot/user/print"}, 6*time.Second); cmdErr == nil {
		for _, r := range rows {
			uName := strings.TrimSpace(r["name"])
			if uName != "default-trial" && strings.EqualFold(uName, cleanUser) && r[".id"] != "" {
				_, _ = s.Command([]string{"/ip/hotspot/user/set", "=.id=" + r[".id"], "=disabled=no"}, 6*time.Second)
			}
		}
	}

	// Kick active sessions so fresh quota begins cleanly
	kicked = s.DisconnectSubscriberSessions(preferredVersion, cleanUser)
	return kicked, nil
}

// ExecuteRemoteCommand executes an admin command document against MikroTik.
func (s *Session) ExecuteRemoteCommand(cmdType string, params map[string]any) (string, error) {
	strParam := func(k string) string {
		if v, ok := params[k]; ok && v != nil {
			return strings.TrimSpace(fmt.Sprintf("%v", v))
		}
		return ""
	}

	switch cmdType {
	case "reboot_device":
		_, err := s.Command([]string{"/system/reboot"}, 5*time.Second)
		if err != nil && !strings.Contains(strings.ToLower(err.Error()), "eof") {
			return "", err
		}
		return "تم إرسال أمر إعادة التشغيل إلى الميكروتيك من وحدة OpenWrt.", nil

	case "disconnect_client":
		clientName := strParam("clientName")
		if clientName == "" {
			return "", errors.New("اسم العميل مطلوب لقطع الجلسة")
		}
		removed := s.DisconnectSubscriberSessions("auto", clientName)
		return fmt.Sprintf("تم قطع جلسة العميل %s (%d جلسة).", clientName, removed), nil

	case "disable_client", "enable_client":
		clientName := strParam("clientName")
		if clientName == "" {
			return "", errors.New("اسم العميل مطلوب")
		}
		pause := cmdType == "disable_client"
		verb := "تفعيل"
		if pause {
			verb = "تعطيل"
		}
		kicked, err := s.ToggleSubscriberPackage("auto", clientName, pause)
		if err != nil {
			return "", err
		}
		if pause && kicked > 0 {
			return fmt.Sprintf("تم %s حساب %s وفصل %d جلسة نشطة.", verb, clientName, kicked), nil
		}
		return fmt.Sprintf("تم %s حساب %s بنجاح.", verb, clientName), nil

	case "change_profile":
		clientName := strParam("clientName")
		newProfile := strParam("profile")
		if clientName == "" || newProfile == "" {
			return "", errors.New("اسم العميل واسم الباقة مطلوبان")
		}
		updated := 0
		if rows, err := s.Command([]string{"/ppp/secret/print"}, 8*time.Second); err == nil {
			for _, r := range rows {
				if strings.EqualFold(strings.TrimSpace(r["name"]), clientName) && r[".id"] != "" {
					if _, err := s.Command([]string{"/ppp/secret/set", "=.id=" + r[".id"], "=profile=" + newProfile}, 6*time.Second); err == nil {
						updated++
					}
				}
			}
		}
		if ver, err := s.DetectUserManVersion("auto"); err == nil {
			if ver == "v7" {
				if _, err := s.Command([]string{"/user-manager/user-profile/add", "=user=" + clientName, "=profile=" + newProfile}, 8*time.Second); err == nil {
					updated++
				}
			} else {
				cust := s.detectV6Customer()
				if _, err := s.Command([]string{"/tool/user-manager/user/create-and-activate-profile", "=numbers=" + clientName, "=customer=" + cust, "=profile=" + newProfile}, 8*time.Second); err == nil {
					updated++
				}
			}
		}
		return fmt.Sprintf("تم تغيير باقة %s إلى %s.", clientName, newProfile), nil

	case "renew_package":
		clientName := strParam("clientName")
		newProfile := strParam("profile")
		if clientName == "" || newProfile == "" {
			return "", errors.New("اسم المشترك واسم الباقة مطلوبان للتجديد التلقائي")
		}
		kicked, err := s.RenewSubscriberPackage("auto", clientName, newProfile)
		if err != nil {
			return "", err
		}
		if kicked > 0 {
			return fmt.Sprintf("تم تجديد باقة %s (%s) وتصفير العدادات وفصل %d جلسة نشطة بنجاح.", clientName, newProfile, kicked), nil
		}
		return fmt.Sprintf("تم تجديد باقة %s (%s) وتصفير العدادات وتفعيلها بنجاح.", clientName, newProfile), nil

	case "backup_now":
		name := fmt.Sprintf("mossadnet-%s", time.Now().UTC().Format("20060102-150405"))
		if _, err := s.Command([]string{"/system/backup/save", "=name=" + name}, 15*time.Second); err != nil {
			return "", err
		}
		return fmt.Sprintf("تم إنشاء نسخة احتياطية (%s.backup) داخل الميكروتيك.", name), nil
	}

	return "", fmt.Errorf("نوع أمر غير مدعوم: %s", cmdType)
}

// ExportCompactSummary builds a lightweight RouterOS inventory & User Manager text backup suitable for sending to Telegram.
func (s *Session) ExportCompactSummary(preferredUM string) (filename string, content []byte, err error) {
	snap, err := s.FetchUserManSnapshot(preferredUM)
	if err != nil && snap == nil {
		return "", nil, err
	}
	var b strings.Builder
	now := time.Now().UTC().Format(time.RFC3339)
	id := "mikrotik"
	if snap != nil && snap.Identity != "" {
		id = sanitizeDocID(snap.Identity)
	}
	b.WriteString("# MossadNet OpenWrt Automated Backup\n")
	b.WriteString("# GeneratedAt: " + now + "\n")
	b.WriteString("# Note: Subscriber & PPPoE passwords are redacted for Telegram security.\n")
	if snap != nil {
		b.WriteString(fmt.Sprintf("# Identity: %s | Board: %s | RouterOS: %s | UserMan: %s\n\n",
			snap.Identity, snap.BoardName, snap.ROSVersion, snap.Version))
		for _, p := range snap.Profiles {
			b.WriteString(fmt.Sprintf("# PROFILE name=%q rate=%q price=%.2f validity=%q limit=%d\n",
				p.Name, p.RateLimit, p.Price, p.Validity, p.TransferLimit))
		}
		b.WriteString("\n")
		v6Cust := ""
		if snap.Version != "v7" {
			v6Cust = s.detectV6Customer()
		}
		for _, u := range snap.Users {
			dis := "no"
			if u.Disabled {
				dis = "yes"
			}
			if snap.Version == "v7" {
				b.WriteString(fmt.Sprintf("/user-manager user add name=%q password=%q disabled=%s comment=%q\n",
					u.Name, "***REDACTED***", dis, u.FullName+" | TEL:"+u.Phone+" | LOC:"+u.Location))
				if u.Profile != "" {
					b.WriteString(fmt.Sprintf("/user-manager user-profile add user=%q profile=%q\n", u.Name, u.Profile))
				}
			} else {
				b.WriteString(fmt.Sprintf("/tool user-manager user add customer=%q username=%q password=%q first-name=%q phone=%q location=%q disabled=%s\n",
					v6Cust, u.Name, "***REDACTED***", u.FullName, u.Phone, u.Location, dis))
			}
		}
	}
	if pppSecs, err := s.Command([]string{"/ppp/secret/print"}, 8*time.Second); err == nil && len(pppSecs) > 0 {
		b.WriteString("\n# PPPoE Secrets\n")
		for _, r := range pppSecs {
			b.WriteString(fmt.Sprintf("/ppp secret add name=%q password=%q profile=%q service=%q comment=%q\n",
				r["name"], "***REDACTED***", r["profile"], firstNonEmpty(r["service"], "any"), r["comment"]))
		}
	}
	fname := fmt.Sprintf("%s-%s.rsc", id, time.Now().UTC().Format("20060102-1504"))
	return fname, []byte(b.String()), nil
}

// detectV6Customer returns the real RouterOS v6 User Manager customer owner, avoiding hardcoded "admin".
func (s *Session) detectV6Customer() string {
	if rows, err := s.Command([]string{"/tool/user-manager/user/print"}, 6*time.Second); err == nil {
		for _, r := range rows {
			if c := strings.TrimSpace(r["customer"]); c != "" {
				return c
			}
		}
	}
	if rows, err := s.Command([]string{"/tool/user-manager/customer/print"}, 6*time.Second); err == nil {
		for _, r := range rows {
			if c := strings.TrimSpace(r["login"]); c != "" {
				return c
			}
		}
	}
	if s.username != "" {
		return s.username
	}
	return "admin"
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
