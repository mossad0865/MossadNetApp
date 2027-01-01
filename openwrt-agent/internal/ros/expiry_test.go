package ros

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestParseValidityDuration(t *testing.T) {
	cases := []struct {
		in   string
		want time.Duration
	}{
		{"4w2d", 30 * 24 * time.Hour},
		{"30d", 30 * 24 * time.Hour},
		{"1w", 7 * 24 * time.Hour},
		{"1d12h", 36 * time.Hour},
		{"unlimited", 0},
		{"0s", 0},
		{"", 0},
	}
	for _, tc := range cases {
		if got := ParseValidityDuration(tc.in); got != tc.want {
			t.Errorf("ParseValidityDuration(%q) = %v, want %v", tc.in, got, tc.want)
		}
	}
}

func TestParseRouterOSTimeAndComputeEndTime(t *testing.T) {
	ts, ok := ParseRouterOSTime("dec/28/2026 14:30:00")
	if !ok {
		t.Fatalf("expected dec/28/2026 14:30:00 to parse")
	}
	if ts.Year() != 2026 || ts.Month() != time.December || ts.Day() != 28 {
		t.Fatalf("unexpected parsed date: %v", ts)
	}

	if tsDot, ok := ParseRouterOSTime("2027.03.15 10:00:00"); !ok || tsDot.Month() != time.March || tsDot.Day() != 15 {
		t.Fatalf("expected dot-separated date to parse, got %v %v", tsDot, ok)
	}
	if tsSpace, ok := ParseRouterOSTime("02 jan 2027 08:30:00"); !ok || tsSpace.Month() != time.January || tsSpace.Day() != 2 {
		t.Fatalf("expected month-space date to parse, got %v %v", tsSpace, ok)
	}
	for _, bad := range []string{"Not known", "unknown", "Not set", "n/a", "unlimited", "none"} {
		if _, ok := ParseRouterOSTime(bad); ok {
			t.Errorf("expected %q to NOT parse as a date", bad)
		}
	}

	ts7, ok := ParseRouterOSTime("2026-12-01 10:00:00")
	if !ok {
		t.Fatalf("expected 2026-12-01 10:00:00 to parse")
	}
	if got := ComputeEndTimeFromValidity("4w2d", ts7); got != "2026-12-31 10:00" {
		t.Errorf("ComputeEndTimeFromValidity = %q, want 2026-12-31 10:00", got)
	}
	if got := ComputeEndTimeFromValidity("unlimited", ts7); got != "" {
		t.Errorf("expected empty endTime for unlimited, got %q", got)
	}
}

func TestResolveRosEndTimeDirectOnly(t *testing.T) {
	// till-time has top priority over v7End and actual-profile-end-time
	got := resolveRosEndTime(map[string]string{
		"till-time":               "mar/28/2027 14:30:00",
		"actual-profile-end-time": "jan/10/2027 10:00:00",
	}, "2027-01-20 10:00:00")
	if got != "2027-03-28 14:30:00" {
		t.Fatalf("till-time priority failed: got %q, want 2027-03-28 14:30:00", got)
	}

	// Must NOT fabricate from left-time or start-time
	noFab := resolveRosEndTime(map[string]string{
		"actual-profile-left": "30d",
		"left-time":           "15d",
		"start-time":          "2026-12-20 10:00:00",
	}, "")
	if noFab != "" {
		t.Fatalf("expected empty endTime when only left-time/start-time present, got %q", noFab)
	}

	// Unlimited literal
	if unlim := resolveRosEndTime(map[string]string{"till-time": "unlimited"}, ""); unlim != "unlimited" {
		t.Fatalf("expected unlimited, got %q", unlim)
	}
}

func TestSelectBestV7UserProfilesStacked(t *testing.T) {
	rows := []map[string]string{
		{"user": "Ahmed", "profile": "Old-10M", "state": "used", "end-time": "2026-01-01 00:00:00"},
		{"user": "ahmed", "profile": "Home-20M", "state": "running-active", "end-time": "2027-01-20 23:59:00"},
		{"user": "ahmed", "profile": "Home-20M", "state": "waiting", "end-time": "2027-02-19 23:59:00"},
		{"user": "ahmed", "profile": "Home-20M", "state": "waiting", "end-time": "2027-03-21 23:59:00"},
		// Queued waiting profiles with blank end-time anchored to active row's real end-time
		{"user": "omar", "profile": "Home-10M", "state": "running-active", "end-time": "2027-01-20 12:00:00"},
		{"user": "omar", "profile": "Home-10M", "state": "waiting", "end-time": ""},
		{"user": "omar", "profile": "Home-10M", "state": "waiting", "end-time": ""},
		// Waiting-only with no real end-time must NOT fabricate from now
		{"user": "sara", "profile": "Home-10M", "state": "waiting", "end-time": ""},
	}
	profilesLower := map[string]UMProfile{
		"home-10m": {Name: "Home-10M", Validity: "30d"},
		"home-20m": {Name: "Home-20M", Validity: "30d"},
	}

	selected := selectBestV7UserProfiles(rows, profilesLower)
	if selected["ahmed"].profile != "Home-20M" || selected["ahmed"].state != "running-active" {
		t.Fatalf("unexpected active profile for ahmed: %+v", selected["ahmed"])
	}
	if selected["ahmed"].endTime != "2027-03-21 23:59:00" {
		t.Fatalf("expected stacked furthest endTime 2027-03-21 23:59:00, got %q", selected["ahmed"].endTime)
	}
	if selected["omar"].endTime != "2027-03-21 12:00:00" {
		t.Fatalf("expected queued waiting stacked endTime 2027-03-21 12:00:00, got %q", selected["omar"].endTime)
	}
	if selected["sara"].endTime != "" {
		t.Fatalf("expected empty endTime for waiting-only user without real date, got %q", selected["sara"].endTime)
	}
}

func TestExtractV6PortalTillTime(t *testing.T) {
	// Till time prioritized over End time, and furthest stacked Till time selected
	html := `<html><body>
		<a href="/user?logout=1">Logout</a>
		<table>
			<tr><th>End time</th><td>jan/15/2027 12:00:00</td></tr>
			<tr><th>Till time</th><td>feb/14/2027 12:00:00</td></tr>
			<tr><th>Till time</th><td>mar/16/2027 12:00:00</td></tr>
		</table>
	</body></html>`
	et, auth := ExtractV6PortalTillTime(html)
	if !auth || et != "2027-03-16 12:00:00" {
		t.Fatalf("ExtractV6PortalTillTime stacked = (%q, %v), want (2027-03-16 12:00:00, true)", et, auth)
	}

	// "Not known" returns empty endTime but authenticated=true (authoritative empty)
	notKnownHTML := `<html><body>
		<a href="/user?logout=1">Logout</a>
		<table>
			<tr><th>Till time</th><td>Not known</td></tr>
			<tr><th>Time left</th><td>30d</td></tr>
		</table>
	</body></html>`
	et2, auth2 := ExtractV6PortalTillTime(notKnownHTML)
	if !auth2 || et2 != "" {
		t.Fatalf("ExtractV6PortalTillTime Not known = (%q, %v), want (\"\", true)", et2, auth2)
	}

	// Unlimited
	unlimHTML := `<html><body><a href="/user?logout=1">Logout</a><table><tr><th>Till time</th><td>Unlimited</td></tr></table></body></html>`
	et3, auth3 := ExtractV6PortalTillTime(unlimHTML)
	if !auth3 || et3 != "unlimited" {
		t.Fatalf("ExtractV6PortalTillTime Unlimited = (%q, %v), want (unlimited, true)", et3, auth3)
	}

	// Horizontal multi-column Profiles table (RouterOS v6 /user Profiles tab)
	multiColHTML := `<html><body>
		<a href="/user?logout=1">Logout</a>
		<table>
			<tr><th>Profile</th><th>State</th><th>Till time</th></tr>
			<tr><td>10M-Month</td><td>Active</td><td>feb/19/2027 10:00:00</td></tr>
			<tr><td>10M-Month</td><td>Waiting</td><td>mar/21/2027 10:00:00</td></tr>
		</table>
	</body></html>`
	etMulti, authMulti := ExtractV6PortalTillTime(multiColHTML)
	if !authMulti || etMulti != "2027-03-21 10:00:00" {
		t.Fatalf("ExtractV6PortalTillTime multi-col = (%q, %v), want (2027-03-21 10:00:00, true)", etMulti, authMulti)
	}

	// Login page returns authenticated=false
	loginHTML := `<html><body><form action="/user"><input name="name"/><input type="password" name="password"/></form></body></html>`
	et4, auth4 := ExtractV6PortalTillTime(loginHTML)
	if auth4 || et4 != "" {
		t.Fatalf("ExtractV6PortalTillTime login = (%q, %v), want (\"\", false)", et4, auth4)
	}
}

func TestFetchV6UserPortalTillTimeHTTP(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/user" && r.URL.RawQuery == "":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(`<html><body>
				<form method="post" action="/user/login">
					<input type="hidden" name="subs" value="public1" />
					<input type="text" name="name" />
					<input type="password" name="password" />
				</form>
			</body></html>`))
		case r.Method == http.MethodPost && r.URL.Path == "/user/login":
			_ = r.ParseForm()
			if r.FormValue("subs") == "public1" && r.FormValue("name") == "01012345678" && r.FormValue("password") == "pass123" {
				http.SetCookie(w, &http.Cookie{Name: "umsid", Value: "tok_ok", Path: "/"})
				http.Redirect(w, r, "/user?page=status", http.StatusFound)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`<html><body><form><input name="name"/><input type="password" name="password"/></form></body></html>`))
		case r.Method == http.MethodGet && r.URL.Path == "/user" && r.URL.RawQuery == "page=status":
			c, err := r.Cookie("umsid")
			if err != nil || c.Value != "tok_ok" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(`<html><body>
				<a href="/user?logout=1">Logout</a>
				<table>
					<tr><th>Actual profile</th><td>Home-20M</td></tr>
					<tr><th>Till time</th><td>mar/28/2027 14:30:00</td></tr>
				</table>
			</body></html>`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	baseURL := srv.URL + "/user"
	et, auth, reachable := FetchV6UserPortalTillTime(context.Background(), baseURL, "01012345678", "pass123")
	if !reachable || !auth || et != "2027-03-28 14:30:00" {
		t.Fatalf("FetchV6UserPortalTillTime valid = (%q, auth=%v, reach=%v), want (2027-03-28 14:30:00, true, true)", et, auth, reachable)
	}

	etBad, authBad, reachBad := FetchV6UserPortalTillTime(context.Background(), baseURL, "01012345678", "wrong")
	if !reachBad || authBad || etBad != "" {
		t.Fatalf("FetchV6UserPortalTillTime wrong pass = (%q, auth=%v, reach=%v), want (\"\", false, true)", etBad, authBad, reachBad)
	}
}

func TestCandidateAndExtractV6AdminUsermanTillTimes(t *testing.T) {
	cands := CandidateAdminUsermanURLs("http://192.168.88.1/user", "192.168.88.1")
	if len(cands) == 0 || cands[0] != "http://192.168.88.1/userman" {
		t.Fatalf("CandidateAdminUsermanURLs unexpected = %v", cands)
	}

	// HTML user table parsing
	adminHTML := `<html><body>
		<table>
			<tr><th>Username</th><th>Actual profile</th><th>Till time</th></tr>
			<tr><td>01012345678</td><td>Home-20M</td><td>mar/28/2027 14:30:00</td></tr>
			<tr><td>01099998888</td><td>VIP-Open</td><td>Unlimited</td></tr>
			<tr><td>01000001111</td><td>New-10M</td><td>Not known</td></tr>
		</table>
	</body></html>`
	got, ok := ExtractV6AdminUsermanTillTimes(adminHTML)
	if !ok {
		t.Fatalf("expected ExtractV6AdminUsermanTillTimes HTML to succeed")
	}
	if got["01012345678"] != "2027-03-28 14:30:00" {
		t.Fatalf("got 01012345678 = %q, want 2027-03-28 14:30:00", got["01012345678"])
	}
	if got["01099998888"] != "unlimited" {
		t.Fatalf("got 01099998888 = %q, want unlimited", got["01099998888"])
	}
	if _, exists := got["01000001111"]; exists {
		t.Fatalf("expected Not known user to be omitted, got %q", got["01000001111"])
	}

	// JSON array parsing
	adminJSON := `[{"username":"Ahmed","till-time":"apr/15/2027 10:00:00"},{"name":"Sara","end-time":"2027-05-01 09:00:00"}]`
	gotJSON, okJSON := ExtractV6AdminUsermanTillTimes(adminJSON)
	if !okJSON || gotJSON["ahmed"] != "2027-04-15 10:00:00" || gotJSON["sara"] != "2027-05-01 09:00:00" {
		t.Fatalf("ExtractV6AdminUsermanTillTimes JSON unexpected: %v (ok=%v)", gotJSON, okJSON)
	}
}

func TestFetchV6AdminUsermanTillTimesHTTP(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/userman" && r.URL.RawQuery == "":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(`<html><body>
				<form method="post" action="/userman/login">
					<input type="text" name="login" />
					<input type="password" name="password" />
				</form>
			</body></html>`))
		case r.Method == http.MethodPost && r.URL.Path == "/userman/login":
			_ = r.ParseForm()
			if r.FormValue("login") == "admin" && r.FormValue("password") == "secret" {
				http.SetCookie(w, &http.Cookie{Name: "umadmin", Value: "ok", Path: "/"})
				http.Redirect(w, r, "/userman?page=users", http.StatusFound)
				return
			}
			w.WriteHeader(http.StatusUnauthorized)
		case r.Method == http.MethodGet && r.URL.Path == "/userman" && r.URL.RawQuery == "page=users":
			c, err := r.Cookie("umadmin")
			if err != nil || c.Value != "ok" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(`<html><body>
				<table>
					<tr><th>Username</th><th>Till time</th></tr>
					<tr><td>01012345678</td><td>mar/28/2027 14:30:00</td></tr>
					<tr><td>01022223333</td><td>apr/02/2027 08:00:00</td></tr>
				</table>
			</body></html>`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	res, ok := FetchV6AdminUsermanTillTimes(context.Background(), []string{srv.URL + "/userman"}, "admin", "secret")
	if !ok || res["01012345678"] != "2027-03-28 14:30:00" || res["01022223333"] != "2027-04-02 08:00:00" {
		t.Fatalf("FetchV6AdminUsermanTillTimes unexpected: %v (ok=%v)", res, ok)
	}
}

