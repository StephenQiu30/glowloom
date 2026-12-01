package domain_test

import (
	"net/url"
	"testing"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

func TestCenterWindowAndIdentifiers(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	for _, raw := range []string{"lookup=private-text", "service=backend&service=canvas", "from=2020-01-01T00:00:00Z", "before=-1", "group=private", "q=" + string(make([]byte, 130))} {
		v, _ := url.ParseQuery(raw)
		if _, err := domain.ParseCenterFilter(v, now); err == nil {
			t.Errorf("accepted invalid filter %q", raw)
		}
	}
	f, err := domain.ParseCenterFilter(url.Values{"lookup": {"00000000-0000-4000-8000-000000000001"}}, now)
	if err != nil || f.To.Sub(f.From) != 24*time.Hour {
		t.Fatalf("default window: %+v %v", f, err)
	}
}
