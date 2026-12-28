package ros

import (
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
