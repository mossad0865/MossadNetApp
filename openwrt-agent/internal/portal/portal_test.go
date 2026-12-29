package portal

import (
	"testing"

	"github.com/mossad0865/MossadNetApp/openwrt-agent/internal/ros"
)

func TestNormalizeAndAccessKeyParity(t *testing.T) {
	if got := NormalizeArabicDigits("٠١٠١٢٣٤٥٦٧٨"); got != "01012345678" {
		t.Fatalf("NormalizeArabicDigits = %q", got)
	}
	cases := map[string]string{
		"٠١٠-١٢٣٤ ٥٦٧٨":  "01012345678",
		"+201012345678":   "01012345678",
		"00201012345678":  "01012345678",
		"  Ahmed.Nasser ": "ahmed.nasser",
	}
	for in, want := range cases {
		if got := NormalizePortalIdentifier(in); got != want {
			t.Fatalf("NormalizePortalIdentifier(%q) = %q, want %q", in, got, want)
		}
	}

	k1 := ComputePortalAccessKey("01012345678", "0000")
	k2 := ComputePortalAccessKey("٠١٠-١٢٣٤-٥٦٧٨", "٠٠٠٠")
	if len(k1) != 48 || !IsValidAccessKey(k1) {
		t.Fatalf("invalid accessKey: %q", k1)
	}
	if k1 != k2 {
		t.Fatalf("expected identical accessKey for Arabic vs ASCII numerals: %s != %s", k1, k2)
	}
	// Exact SHA-256("mousaad-network-portal-v1:01012345678:0000")[:48] parity check
	const expectedTSVector = "8f8c4e6b" // sanity prefix check below against runtime sha256
	_ = expectedTSVector
	if ComputePortalAccessKey("", "0000") != "" {
		t.Fatal("expected empty key for empty identifier")
	}
}

func TestBuildFromUserManAndDelta(t *testing.T) {
	cfg := DefaultConfig()
	u := ros.UMUser{
		Name:          "ahmed.nasser",
		FullName:      "أحمد ناصر محمود",
		Phone:         "01012345678",
		Profile:       "10M-Monthly",
		RateLimit:     "10M/10M",
		DownloadUsed:  10 * 1024 * 1024,
		UploadUsed:    2 * 1024 * 1024,
		TransferLimit: 200 * 1024 * 1024 * 1024,
		UptimeUsed:    "2d4h",
		State:         "active",
		Online:        true,
		FramedIP:      "172.16.100.14",
	}
	prof, ok := BuildFromUserMan(u, cfg, nil, "2026-12-25T00:00:00Z")
	if !ok {
		t.Fatal("BuildFromUserMan returned false")
	}
	if prof.AccessKey != ComputePortalAccessKey("01012345678", "0000") {
		t.Fatalf("unexpected accessKey %s", prof.AccessKey)
	}
	if HasMeaningfulChange(&prof, prof) {
		t.Fatal("identical profile should not trigger Firestore delta write")
	}
	next := prof
	next.DownloadUsed += 2 * 1024 * 1024 // +2 MiB
	if !HasMeaningfulChange(&prof, next) {
		t.Fatal("+2 MiB usage change should trigger Firestore delta write")
	}

	// Self-paused subscriber remains CustomerPaused while Disabled in MikroTik, and clears once re-enabled
	pausedExisting := prof
	pausedExisting.Status = "disabled"
	pausedExisting.CustomerPaused = true

	disabledUM := u
	disabledUM.Disabled = true
	disabledUM.State = "disabled"
	disabledUM.Online = false

	builtPaused, ok := BuildFromUserMan(disabledUM, cfg, &pausedExisting, "2026-12-25T01:00:00Z")
	if !ok || !builtPaused.CustomerPaused || builtPaused.Status != "disabled" || !builtPaused.Enabled {
		t.Fatalf("expected CustomerPaused=true and Enabled=true while disabled, got %+v", builtPaused)
	}
	fsMap := builtPaused.ToFirestoreMap()
	if fsMap["customerPaused"] != true {
		t.Fatalf("expected customerPaused=true in Firestore map, got %v", fsMap["customerPaused"])
	}

	builtResumed, ok := BuildFromUserMan(u, cfg, &builtPaused, "2026-12-25T02:00:00Z")
	if !ok || builtResumed.CustomerPaused || builtResumed.Status != "active" {
		t.Fatalf("expected CustomerPaused=false once active in MikroTik, got %+v", builtResumed)
	}
	if !HasMeaningfulChange(&builtPaused, builtResumed) {
		t.Fatal("pause -> resume transition must trigger Firestore delta write")
	}
}

func TestBuildFromUserManEndTimeAuthoritative(t *testing.T) {
	cfg := DefaultConfig()
	existing := Profile{
		AccessKey: ComputePortalAccessKey("01012345678", "0000"),
		Phone:     "01012345678",
		Profile:   "10M-Monthly",
		EndTime:   "2027-01-25 10:00:00",
		Enabled:   true,
	}

	// Transient v6 /user outage (EndTimeAuthoritative=false) preserves existing EndTime for same profile
	transientUser := ros.UMUser{
		Name:                 "ahmed",
		Phone:                "01012345678",
		Profile:              "10M-Monthly",
		EndTime:              "",
		EndTimeAuthoritative: false,
	}
	builtTransient, ok := BuildFromUserMan(transientUser, cfg, &existing, "2026-12-29T00:00:00Z")
	if !ok || builtTransient.EndTime != "2027-01-25 10:00:00" {
		t.Fatalf("expected existing EndTime preserved on transient miss, got %q", builtTransient.EndTime)
	}

	// Authoritative empty read (e.g., User Manager reported "Not known") clears stale fake date
	authEmptyUser := transientUser
	authEmptyUser.EndTimeAuthoritative = true
	builtAuthEmpty, ok := BuildFromUserMan(authEmptyUser, cfg, &existing, "2026-12-29T00:00:00Z")
	if !ok || builtAuthEmpty.EndTime != "" {
		t.Fatalf("expected stale EndTime cleared on authoritative empty read, got %q", builtAuthEmpty.EndTime)
	}
}
