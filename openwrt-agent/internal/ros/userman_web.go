package ros

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"html"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// LoginFormMeta describes a MikroTik User Manager /user HTML login form.
type LoginFormMeta struct {
	ActionURL     string
	UsernameField string
	PasswordField string
	HiddenFields  map[string]string
}

var (
	formTagRe      = regexp.MustCompile(`(?is)<form\b([^>]*)>([\s\S]*?)</form>`)
	inputTagRe     = regexp.MustCompile(`(?is)<input\b([^>]*)/?>`)
	attrRe         = regexp.MustCompile(`(?is)([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>` + "`" + `]+))`)
	htmlPairRe     = regexp.MustCompile(`(?is)<(?:t[hd]|dt)\b[^>]*>([\s\S]{1,140}?)</(?:t[hd]|dt)>\s*<(?:t[hd]|dd)\b[^>]*>([\s\S]{1,240}?)</(?:t[hd]|dd)>`)
	htmlTableRe    = regexp.MustCompile(`(?is)<table\b[^>]*>([\s\S]*?)</table>`)
	htmlRowRe      = regexp.MustCompile(`(?is)<tr\b[^>]*>([\s\S]*?)</tr>`)
	htmlCellRe     = regexp.MustCompile(`(?is)<t[hd]\b[^>]*>([\s\S]*?)</t[hd]>`)
	scriptStyleRe  = regexp.MustCompile(`(?is)<(?:script|style)\b[^>]*>[\s\S]*?</(?:script|style)>`)
	htmlTagRe      = regexp.MustCompile(`<[^>]+>`)
	wsCollapseRe   = regexp.MustCompile(`\s+`)
	inlineTillRe   = regexp.MustCompile(`(?im)\b(?:till[\s-]*time|valid[\s-]*(?:till|until))\s*[:=]\s*([^\r\n|<]{3,48})`)
	inlineEndRe    = regexp.MustCompile(`(?im)\b(?:end[\s-]*time|expir(?:es|ation)?(?:\s+(?:at|date|time))?)\s*[:=]\s*([^\r\n|<]{3,48})`)
)

func parseTagAttrs(raw string) map[string]string {
	attrs := make(map[string]string)
	for _, m := range attrRe.FindAllStringSubmatch(raw, -1) {
		key := strings.ToLower(strings.TrimSpace(m[1]))
		val := m[2]
		if val == "" {
			val = m[3]
		}
		if val == "" {
			val = m[4]
		}
		attrs[key] = strings.TrimSpace(html.UnescapeString(val))
	}
	return attrs
}

// ExtractLoginFormMeta inspects a MikroTik /user HTML page to discover the exact login form
// action URL, username/password input names, and hidden fields (such as subs or public-id).
func ExtractLoginFormMeta(htmlBody, baseURL string) LoginFormMeta {
	meta := LoginFormMeta{
		ActionURL:     baseURL,
		UsernameField: "name",
		PasswordField: "password",
		HiddenFields:  make(map[string]string),
	}
	forms := formTagRe.FindAllStringSubmatch(htmlBody, -1)
	if len(forms) == 0 {
		return meta
	}

	selected := forms[0]
	for _, f := range forms {
		if strings.Contains(strings.ToLower(f[2]), `type="password"`) ||
			strings.Contains(strings.ToLower(f[2]), `type='password'`) ||
			strings.Contains(strings.ToLower(f[2]), `name="password"`) {
			selected = f
			break
		}
	}

	formAttrs := parseTagAttrs(selected[1])
	if action := strings.TrimSpace(formAttrs["action"]); action != "" {
		if base, err := url.Parse(baseURL); err == nil {
			if ref, err2 := url.Parse(action); err2 == nil {
				resolved := base.ResolveReference(ref)
				if resolved.Scheme == "http" || resolved.Scheme == "https" {
					meta.ActionURL = resolved.String()
				}
			}
		}
	}

	foundUser := false
	foundPass := false
	for _, inp := range inputTagRe.FindAllStringSubmatch(selected[2], -1) {
		attrs := parseTagAttrs(inp[1])
		name := attrs["name"]
		if name == "" {
			continue
		}
		typ := strings.ToLower(attrs["type"])
		switch typ {
		case "hidden":
			meta.HiddenFields[name] = attrs["value"]
		case "password":
			if !foundPass {
				meta.PasswordField = name
				foundPass = true
			}
		case "submit", "button", "reset", "checkbox", "radio", "image", "file":
			continue
		default:
			if !foundUser {
				lowerName := strings.ToLower(name)
				if lowerName == "name" || lowerName == "login" || lowerName == "username" || lowerName == "user" || typ == "" || typ == "text" {
					meta.UsernameField = name
					foundUser = true
				}
			}
		}
	}
	return meta
}

func isUnlimitedLiteral(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "unlimited", "never", "infinity", "∞", "غير محدود", "مفتوح":
		return true
	default:
		return false
	}
}

func stripTagsClean(raw string) string {
	s := htmlTagRe.ReplaceAllString(raw, " ")
	s = html.UnescapeString(s)
	return strings.TrimSpace(wsCollapseRe.ReplaceAllString(s, " "))
}

// ExtractV6PortalTillTime extracts the subscriber's expiry date directly from MikroTik User Manager's
// `/user` HTML status page (or JSON response), prioritizing `Till time` over `End time` and selecting
// the furthest date when multiple stacked profiles are listed.
// It NEVER estimates expiry from `Time left` or renewal timestamps.
func ExtractV6PortalTillTime(body string) (endTime string, authenticated bool) {
	trimmed := strings.TrimSpace(body)
	if trimmed == "" {
		return "", false
	}

	// 1. Handle JSON payload (e.g., RouterOS v7 /um endpoints)
	if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
		var raw any
		if err := json.Unmarshal([]byte(trimmed), &raw); err == nil {
			var bestTill, bestFallback time.Time
			var hasTill, hasFallback bool
			var tillUnlim, fallbackUnlim bool
			sawUserField := false

			considerVal := func(val string, isTill bool) {
				v := strings.TrimSpace(val)
				if v == "" {
					return
				}
				if isUnlimitedLiteral(v) {
					if isTill {
						tillUnlim = true
					} else {
						fallbackUnlim = true
					}
					return
				}
				if ts, ok := ParseRouterOSTime(v); ok {
					if isTill {
						if !hasTill || ts.After(bestTill) {
							bestTill = ts
							hasTill = true
						}
					} else if !hasFallback || ts.After(bestFallback) {
						bestFallback = ts
						hasFallback = true
					}
				}
			}

			var walk func(node any)
			walk = func(node any) {
				switch v := node.(type) {
				case []any:
					for _, item := range v {
						walk(item)
					}
				case map[string]any:
					for k, val := range v {
						lk := strings.ToLower(strings.TrimSpace(k))
						if lk == "username" || lk == "name" || lk == "actual-profile" || lk == "profile" ||
							lk == "download-used" || lk == "upload-used" || lk == "uptime-used" {
							sawUserField = true
						}
						if s, ok := val.(string); ok {
							switch lk {
							case "till-time", "till_time", "tilltime", "credit-till-time", "valid-till", "valid-until":
								sawUserField = true
								considerVal(s, true)
							case "end-time", "end_time", "endtime", "actual-profile-end-time", "expire-time", "expires-at":
								sawUserField = true
								considerVal(s, false)
							}
						} else {
							walk(val)
						}
					}
				}
			}
			walk(raw)

			if hasTill {
				return inCairo(bestTill).Format("2006-01-02 15:04:05"), true
			}
			if tillUnlim {
				return "unlimited", true
			}
			if hasFallback {
				return inCairo(bestFallback).Format("2006-01-02 15:04:05"), true
			}
			if fallbackUnlim {
				return "unlimited", true
			}
			if sawUserField {
				return "", true
			}
		}
	}

	// 2. Detect unauthenticated login form
	lower := strings.ToLower(trimmed)
	looksLikeLogin := (strings.Contains(lower, `name="password"`) ||
		strings.Contains(lower, `name='password'`) ||
		strings.Contains(lower, `type="password"`) ||
		strings.Contains(lower, `type='password'`)) &&
		!strings.Contains(lower, "logout") &&
		!strings.Contains(lower, "sign out") &&
		!strings.Contains(lower, "till time") &&
		!strings.Contains(lower, "download used") &&
		!strings.Contains(lower, "uptime used")
	if looksLikeLogin {
		return "", false
	}

	var bestTill, bestFallback time.Time
	var hasTill, hasFallback bool
	var tillUnlim, fallbackUnlim bool
	sawStatusSignal := strings.Contains(lower, "logout") ||
		strings.Contains(lower, "sign out") ||
		strings.Contains(lower, "till time") ||
		strings.Contains(lower, "download used") ||
		strings.Contains(lower, "uptime used") ||
		strings.Contains(lower, "actual profile")

	considerVal := func(val string, isTill bool) {
		v := strings.TrimSpace(val)
		if v == "" {
			return
		}
		if isUnlimitedLiteral(v) {
			if isTill {
				tillUnlim = true
			} else {
				fallbackUnlim = true
			}
			return
		}
		if ts, ok := ParseRouterOSTime(v); ok {
			if isTill {
				if !hasTill || ts.After(bestTill) {
					bestTill = ts
					hasTill = true
				}
			} else if !hasFallback || ts.After(bestFallback) {
				bestFallback = ts
				hasFallback = true
			}
		}
	}

	// 3. Parse <tr><th>/<td> and <dt>/<dd> label/value pairs
	for _, m := range htmlPairRe.FindAllStringSubmatch(trimmed, -1) {
		label := strings.ToLower(strings.Trim(stripTagsClean(m[1]), ": "))
		val := stripTagsClean(m[2])
		if label == "" || val == "" {
			continue
		}
		if strings.Contains(label, "download") || strings.Contains(label, "upload") ||
			strings.Contains(label, "uptime") || strings.Contains(label, "profile") {
			sawStatusSignal = true
		}
		switch {
		case strings.Contains(label, "till time") ||
			strings.Contains(label, "till-time") ||
			strings.Contains(label, "valid till") ||
			strings.Contains(label, "valid until"):
			sawStatusSignal = true
			considerVal(val, true)
		case strings.Contains(label, "end time") ||
			strings.Contains(label, "end-time") ||
			strings.Contains(label, "expir") ||
			strings.Contains(label, "الانتهاء"):
			sawStatusSignal = true
			considerVal(val, false)
		}
	}

	// 3b. Parse horizontal multi-column HTML tables (e.g. RouterOS v6 /user Profiles tab)
	for _, tm := range htmlTableRe.FindAllStringSubmatch(trimmed, -1) {
		rows := htmlRowRe.FindAllStringSubmatch(tm[1], -1)
		if len(rows) < 2 {
			continue
		}
		headerMatches := htmlCellRe.FindAllStringSubmatch(rows[0][1], -1)
		if len(headerMatches) < 2 {
			continue
		}
		var tillCols, endCols []int
		for idx, hm := range headerMatches {
			hdr := strings.ToLower(strings.Trim(stripTagsClean(hm[1]), ": "))
			switch {
			case strings.Contains(hdr, "till time") ||
				strings.Contains(hdr, "till-time") ||
				strings.Contains(hdr, "valid till") ||
				strings.Contains(hdr, "valid until"):
				tillCols = append(tillCols, idx)
				sawStatusSignal = true
			case strings.Contains(hdr, "end time") ||
				strings.Contains(hdr, "end-time") ||
				strings.Contains(hdr, "expir") ||
				strings.Contains(hdr, "الانتهاء"):
				endCols = append(endCols, idx)
				sawStatusSignal = true
			}
		}
		if len(tillCols) == 0 && len(endCols) == 0 {
			continue
		}
		for _, rm := range rows[1:] {
			cells := htmlCellRe.FindAllStringSubmatch(rm[1], -1)
			for _, col := range tillCols {
				if col < len(cells) {
					considerVal(stripTagsClean(cells[col][1]), true)
				}
			}
			for _, col := range endCols {
				if col < len(cells) {
					considerVal(stripTagsClean(cells[col][1]), false)
				}
			}
		}
	}

	// 4. Scan stripped plain text for inline "Till time: <date>" / "End time: <date>"
	plain := scriptStyleRe.ReplaceAllString(trimmed, " ")
	plain = htmlTagRe.ReplaceAllString(plain, "\n")
	plain = html.UnescapeString(plain)

	for _, m := range inlineTillRe.FindAllStringSubmatch(plain, -1) {
		sawStatusSignal = true
		considerVal(m[1], true)
	}
	for _, m := range inlineEndRe.FindAllStringSubmatch(plain, -1) {
		sawStatusSignal = true
		considerVal(m[1], false)
	}

	if hasTill {
		return inCairo(bestTill).Format("2006-01-02 15:04:05"), true
	}
	if tillUnlim {
		return "unlimited", true
	}
	if hasFallback {
		return inCairo(bestFallback).Format("2006-01-02 15:04:05"), true
	}
	if fallbackUnlim {
		return "unlimited", true
	}
	return "", sawStatusSignal
}

// CandidateUserPortalURLs builds a deduplicated ordered list of MikroTik `/user` portal URLs
// from the configured CustomerPortalURL and MikroTik host IP/hostname.
func CandidateUserPortalURLs(portalURL, mikrotikHost string) []string {
	var out []string
	seen := make(map[string]bool)
	add := func(raw string) {
		clean := strings.TrimRight(strings.TrimSpace(raw), "/")
		if clean == "" {
			return
		}
		if !strings.HasPrefix(strings.ToLower(clean), "http://") && !strings.HasPrefix(strings.ToLower(clean), "https://") {
			clean = "http://" + clean
		}
		u, err := url.Parse(clean)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return
		}
		norm := strings.TrimRight(u.String(), "/")
		if !seen[norm] {
			seen[norm] = true
			out = append(out, norm)
		}
	}

	if strings.TrimSpace(portalURL) != "" {
		raw := strings.TrimSpace(portalURL)
		if !strings.HasPrefix(strings.ToLower(raw), "http://") && !strings.HasPrefix(strings.ToLower(raw), "https://") {
			raw = "http://" + raw
		}
		if u, err := url.Parse(raw); err == nil && u.Host != "" {
			p := strings.TrimRight(u.Path, "/")
			if strings.HasSuffix(strings.ToLower(p), "/userman") {
				add(u.Scheme + "://" + u.Host + p[:len(p)-len("/userman")] + "/user")
			} else if p == "" || p == "/" {
				add(u.Scheme + "://" + u.Host + "/user")
			} else {
				add(u.Scheme + "://" + u.Host + p)
			}
			add(u.Scheme + "://" + u.Host + "/user")
		}
	}

	host := strings.TrimSpace(mikrotikHost)
	if host != "" {
		// Strip scheme or port if accidentally included
		host = strings.TrimPrefix(strings.TrimPrefix(host, "http://"), "https://")
		if slash := strings.Index(host, "/"); slash >= 0 {
			host = host[:slash]
		}
		if colon := strings.LastIndex(host, ":"); colon > 0 && !strings.Contains(host, "]") {
			host = host[:colon]
		}
		if host != "" {
			add("http://" + host + "/user")
		}
	}

	return out
}

func newPortalHTTPClient(timeout time.Duration) *http.Client {
	jar, _ := cookiejar.New(nil)
	return &http.Client{
		Jar:     jar,
		Timeout: timeout,
		Transport: &http.Transport{
			TLSClientConfig:     &tls.Config{InsecureSkipVerify: true},
			DisableKeepAlives:   true,
			MaxIdleConnsPerHost: 4,
		},
	}
}

// ProbeV6PortalURL returns the first reachable `/user` URL from candidates, or "" if none respond.
func ProbeV6PortalURL(ctx context.Context, candidates []string) string {
	client := newPortalHTTPClient(2500 * time.Millisecond)
	for _, cand := range candidates {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, cand, nil)
		if err != nil {
			continue
		}
		resp, err := client.Do(req)
		if err != nil {
			continue
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		if resp.StatusCode >= 200 && resp.StatusCode < 400 {
			return cand
		}
	}
	return ""
}

// FetchV6UserPortalTillTime logs into MikroTik RouterOS v6 User Manager's `/user` page as the
// subscriber and reads the exact `Till time` rendered by User Manager (which already reflects
// all stacked profiles).
//
// Returns:
//   - endTime: canonical "YYYY-MM-DD HH:mm:ss", "unlimited", or "" if User Manager shows "Not known"/blank.
//   - authoritative: true when authentication succeeded so an empty endTime authoritatively means no expiry date.
//   - reachable: false when the router web server could not be reached (caller can fast-abort batch sweeps).
func FetchV6UserPortalTillTime(ctx context.Context, baseURL, username, password string) (endTime string, authoritative bool, reachable bool) {
	if strings.TrimSpace(baseURL) == "" || strings.TrimSpace(username) == "" {
		return "", false, true
	}

	client := newPortalHTTPClient(4 * time.Second)
	readBody := func(r *http.Response) string {
		if r == nil || r.Body == nil {
			return ""
		}
		defer r.Body.Close()
		b, _ := io.ReadAll(io.LimitReader(r.Body, 256*1024))
		return string(b)
	}

	// 1. GET login form to pick up exact action URL, field names, hidden inputs, and initial cookies
	getReq, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL, nil)
	if err != nil {
		return "", false, false
	}
	getResp, err := client.Do(getReq)
	if err != nil {
		return "", false, false
	}
	finalGetURL := baseURL
	if getResp.Request != nil && getResp.Request.URL != nil {
		finalGetURL = getResp.Request.URL.String()
	}
	getBody := readBody(getResp)

	form := ExtractLoginFormMeta(getBody, finalGetURL)
	vals := url.Values{}
	for k, v := range form.HiddenFields {
		vals.Set(k, v)
	}
	vals.Set(form.UsernameField, username)
	vals.Set(form.PasswordField, password)
	if form.UsernameField != "login" && !vals.Has("login") {
		vals.Set("login", username)
	}

	// 2. POST credentials
	postReq, err := http.NewRequestWithContext(ctx, http.MethodPost, form.ActionURL, strings.NewReader(vals.Encode()))
	if err != nil {
		return "", false, true
	}
	postReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	postReq.Header.Set("Referer", baseURL)
	postResp, err := client.Do(postReq)
	if err != nil {
		return "", false, false
	}
	postBody := readBody(postResp)

	et, auth := ExtractV6PortalTillTime(postBody)
	if et != "" {
		return et, true, true
	}
	postLower := strings.ToLower(postBody)
	if auth && strings.Contains(postLower, "till time") && strings.Contains(postLower, "not known") {
		return "", true, true
	}
	anyAuth := auth

	// 3. Follow up with status endpoints (some RouterOS v6 templates render Till time on ?page=status or /status)
	followUps := []string{
		baseURL + "?page=status",
		baseURL + "/status",
	}
	for _, nextURL := range followUps {
		if ctx.Err() != nil {
			break
		}
		req, reqErr := http.NewRequestWithContext(ctx, http.MethodGet, nextURL, nil)
		if reqErr != nil {
			continue
		}
		req.Header.Set("Referer", baseURL)
		resp, doErr := client.Do(req)
		if doErr != nil {
			continue
		}
		body := readBody(resp)
		nextET, nextAuth := ExtractV6PortalTillTime(body)
		if nextET != "" {
			return nextET, true, true
		}
		if nextAuth {
			anyAuth = true
		}
	}

	return "", anyAuth, true
}

// CandidateAdminUsermanURLs builds a deduplicated ordered list of MikroTik `/userman` admin panel URLs
// from an optional configured URL (such as `/userman` or `/user`) and the MikroTik host IP/hostname.
func CandidateAdminUsermanURLs(usermanURL, mikrotikHost string) []string {
	var out []string
	seen := make(map[string]bool)
	add := func(raw string) {
		clean := strings.TrimRight(strings.TrimSpace(raw), "/")
		if clean == "" {
			return
		}
		if !strings.HasPrefix(strings.ToLower(clean), "http://") && !strings.HasPrefix(strings.ToLower(clean), "https://") {
			clean = "http://" + clean
		}
		u, err := url.Parse(clean)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return
		}
		norm := strings.TrimRight(u.String(), "/")
		if !seen[norm] {
			seen[norm] = true
			out = append(out, norm)
		}
	}

	if strings.TrimSpace(usermanURL) != "" {
		raw := strings.TrimSpace(usermanURL)
		if !strings.HasPrefix(strings.ToLower(raw), "http://") && !strings.HasPrefix(strings.ToLower(raw), "https://") {
			raw = "http://" + raw
		}
		if u, err := url.Parse(raw); err == nil && u.Host != "" {
			p := strings.TrimRight(u.Path, "/")
			lp := strings.ToLower(p)
			if strings.HasSuffix(lp, "/user") {
				add(u.Scheme + "://" + u.Host + p[:len(p)-len("/user")] + "/userman")
			} else if p == "" || p == "/" {
				add(u.Scheme + "://" + u.Host + "/userman")
			} else {
				add(u.Scheme + "://" + u.Host + p)
			}
			add(u.Scheme + "://" + u.Host + "/userman")
		}
	}

	host := strings.TrimSpace(mikrotikHost)
	if host != "" {
		host = strings.TrimPrefix(strings.TrimPrefix(host, "http://"), "https://")
		if slash := strings.Index(host, "/"); slash >= 0 {
			host = host[:slash]
		}
		if colon := strings.LastIndex(host, ":"); colon > 0 && !strings.Contains(host, "]") {
			host = host[:colon]
		}
		if host != "" {
			add("http://" + host + "/userman")
		}
	}

	return out
}

// ExtractV6AdminUsermanTillTimes parses a MikroTik `/userman` admin user-list response (HTML table
// or JSON array/object) and returns a map of lowercased username -> canonical expiry date
// ("YYYY-MM-DD HH:mm:ss" or "unlimited"), prioritizing `till-time` over `end-time`.
func ExtractV6AdminUsermanTillTimes(body string) (map[string]string, bool) {
	trimmed := strings.TrimSpace(body)
	if trimmed == "" {
		return nil, false
	}

	type accEntry struct {
		bestTill      time.Time
		hasTill       bool
		tillUnlim     bool
		bestFallback  time.Time
		hasFallback   bool
		fallbackUnlim bool
	}
	acc := make(map[string]*accEntry)
	consider := func(user, val string, isTill bool) {
		lu := strings.ToLower(strings.TrimSpace(user))
		v := strings.TrimSpace(val)
		if lu == "" || v == "" {
			return
		}
		entry := acc[lu]
		if entry == nil {
			entry = &accEntry{}
			acc[lu] = entry
		}
		if isUnlimitedLiteral(v) {
			if isTill {
				entry.tillUnlim = true
			} else {
				entry.fallbackUnlim = true
			}
			return
		}
		if ts, ok := ParseRouterOSTime(v); ok {
			if isTill {
				if !entry.hasTill || ts.After(entry.bestTill) {
					entry.bestTill = ts
					entry.hasTill = true
				}
			} else if !entry.hasFallback || ts.After(entry.bestFallback) {
				entry.bestFallback = ts
				entry.hasFallback = true
			}
		}
	}

	// 1. JSON arrays / objects (e.g. MikroTik UserMan AJAX endpoints)
	if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
		var raw any
		if err := json.Unmarshal([]byte(trimmed), &raw); err == nil {
			var walk func(node any)
			walk = func(node any) {
				switch v := node.(type) {
				case []any:
					for _, item := range v {
						walk(item)
					}
				case map[string]any:
					var userVal string
					for _, uk := range []string{"username", "name", "login", "user"} {
						for k, val := range v {
							if strings.EqualFold(strings.TrimSpace(k), uk) {
								if s, ok := val.(string); ok && strings.TrimSpace(s) != "" {
									userVal = strings.TrimSpace(s)
									break
								}
							}
						}
						if userVal != "" {
							break
						}
					}
					if userVal != "" {
						for k, val := range v {
							s, ok := val.(string)
							if !ok {
								continue
							}
							switch strings.ToLower(strings.TrimSpace(k)) {
							case "till-time", "till_time", "tilltime", "credit-till-time", "valid-till", "valid-until":
								consider(userVal, s, true)
							case "end-time", "end_time", "endtime", "actual-profile-end-time", "expire-time", "expires-at":
								consider(userVal, s, false)
							}
						}
					}
					for _, val := range v {
						walk(val)
					}
				}
			}
			walk(raw)
		}
	}

	// 2. HTML multi-column user tables rendered by `/userman`
	for _, tm := range htmlTableRe.FindAllStringSubmatch(trimmed, -1) {
		rows := htmlRowRe.FindAllStringSubmatch(tm[1], -1)
		if len(rows) < 2 {
			continue
		}
		headerMatches := htmlCellRe.FindAllStringSubmatch(rows[0][1], -1)
		if len(headerMatches) < 2 {
			continue
		}
		userCol := -1
		var tillCols, endCols []int
		for idx, hm := range headerMatches {
			hdr := strings.ToLower(strings.Trim(stripTagsClean(hm[1]), ": "))
			switch {
			case userCol == -1 && (hdr == "username" || hdr == "user" || hdr == "name" || hdr == "login" ||
				strings.Contains(hdr, "username") || strings.Contains(hdr, "اسم المستخدم")):
				userCol = idx
			case strings.Contains(hdr, "till time") ||
				strings.Contains(hdr, "till-time") ||
				strings.Contains(hdr, "valid till") ||
				strings.Contains(hdr, "valid until"):
				tillCols = append(tillCols, idx)
			case strings.Contains(hdr, "end time") ||
				strings.Contains(hdr, "end-time") ||
				strings.Contains(hdr, "expir") ||
				strings.Contains(hdr, "الانتهاء"):
				endCols = append(endCols, idx)
			}
		}
		if userCol < 0 || (len(tillCols) == 0 && len(endCols) == 0) {
			continue
		}
		for _, rm := range rows[1:] {
			cells := htmlCellRe.FindAllStringSubmatch(rm[1], -1)
			if userCol >= len(cells) {
				continue
			}
			userVal := stripTagsClean(cells[userCol][1])
			if userVal == "" {
				continue
			}
			for _, col := range tillCols {
				if col < len(cells) {
					consider(userVal, stripTagsClean(cells[col][1]), true)
				}
			}
			for _, col := range endCols {
				if col < len(cells) {
					consider(userVal, stripTagsClean(cells[col][1]), false)
				}
			}
		}
	}

	out := make(map[string]string, len(acc))
	for lu, e := range acc {
		switch {
		case e.hasTill:
			out[lu] = inCairo(e.bestTill).Format("2006-01-02 15:04:05")
		case e.tillUnlim:
			out[lu] = "unlimited"
		case e.hasFallback:
			out[lu] = inCairo(e.bestFallback).Format("2006-01-02 15:04:05")
		case e.fallbackUnlim:
			out[lu] = "unlimited"
		}
	}
	return out, len(out) > 0
}

// FetchV6AdminUsermanTillTimes logs in ONCE to MikroTik RouterOS v6 `/userman` web admin using
// MikroTik's own admin username & password, then extracts the exact `till-time` for all subscribers
// in a single fast session (avoiding dozens of individual `/user` logins).
func FetchV6AdminUsermanTillTimes(ctx context.Context, candidates []string, adminUser, adminPass string) (map[string]string, bool) {
	if len(candidates) == 0 || strings.TrimSpace(adminUser) == "" {
		return nil, false
	}

	probeCtx, probeCancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	baseURL := ProbeV6PortalURL(probeCtx, candidates)
	probeCancel()
	if baseURL == "" {
		return nil, false
	}

	client := newPortalHTTPClient(6 * time.Second)
	readBody := func(r *http.Response) string {
		if r == nil || r.Body == nil {
			return ""
		}
		defer r.Body.Close()
		b, _ := io.ReadAll(io.LimitReader(r.Body, 1024*1024))
		return string(b)
	}

	// 1. GET `/userman` login page
	getReq, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL, nil)
	if err != nil {
		return nil, false
	}
	getResp, err := client.Do(getReq)
	if err != nil {
		return nil, false
	}
	finalGetURL := baseURL
	if getResp.Request != nil && getResp.Request.URL != nil {
		finalGetURL = getResp.Request.URL.String()
	}
	getBody := readBody(getResp)

	form := ExtractLoginFormMeta(getBody, finalGetURL)
	vals := url.Values{}
	for k, v := range form.HiddenFields {
		vals.Set(k, v)
	}
	vals.Set(form.UsernameField, adminUser)
	vals.Set(form.PasswordField, adminPass)
	if form.UsernameField != "login" && !vals.Has("login") {
		vals.Set("login", adminUser)
	}
	if form.UsernameField != "name" && !vals.Has("name") {
		vals.Set("name", adminUser)
	}

	// 2. POST admin credentials
	postReq, err := http.NewRequestWithContext(ctx, http.MethodPost, form.ActionURL, strings.NewReader(vals.Encode()))
	if err != nil {
		return nil, false
	}
	postReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	postReq.Header.Set("Referer", baseURL)
	postResp, err := client.Do(postReq)
	if err != nil {
		return nil, false
	}
	postBody := readBody(postResp)

	merged := make(map[string]string)
	mergeInto := func(src map[string]string) {
		for k, v := range src {
			if strings.TrimSpace(v) != "" {
				merged[k] = v
			}
		}
	}

	if found, ok := ExtractV6AdminUsermanTillTimes(postBody); ok {
		mergeInto(found)
		return merged, true
	}

	// 3. Probe common `/userman` admin user-list views using the authenticated session cookies
	followUps := []string{
		baseURL + "?page=users",
		baseURL + "/users",
		baseURL + "/user",
		baseURL + "/um/users",
	}
	for _, nextURL := range followUps {
		if ctx.Err() != nil {
			break
		}
		req, reqErr := http.NewRequestWithContext(ctx, http.MethodGet, nextURL, nil)
		if reqErr != nil {
			continue
		}
		req.Header.Set("Referer", baseURL)
		resp, doErr := client.Do(req)
		if doErr != nil {
			continue
		}
		body := readBody(resp)
		if found, ok := ExtractV6AdminUsermanTillTimes(body); ok {
			mergeInto(found)
			if len(merged) > 0 {
				return merged, true
			}
		}
	}

	return merged, len(merged) > 0
}

