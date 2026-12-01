package analytics_test

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	centerhttp "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/http"
	centerpg "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

type probeObserver struct {
	seen   map[string]bool
	cancel context.CancelFunc
}

func (m probeObserver) Source(service string, probe time.Time, full bool, _ int) {
	if !probe.IsZero() {
		m.seen[service] = true
	}
	if !full && service == "web" && m.seen["backend"] && m.seen["web"] {
		m.cancel()
	}
}

// TestLogflareRequestLookup exercises an actual externally-ingested duplicate pair through the admin route.
func TestLogflareRequestLookup(t *testing.T) {
	request, dsn := os.Getenv("GLOWLOOM_TEST_LOG_REQUEST_ID"), os.Getenv("GLOWLOOM_TEST_LOG_READ_DSN")
	if request == "" || dsn == "" {
		t.Skip("requires isolated Vector and Logflare fixtures")
	}
	if _, err := uuid.Parse(request); err != nil {
		t.Fatal("invalid request fixture")
	}
	tx := analyticsTransaction(t)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	observer := probeObserver{map[string]bool{}, cancel}
	centerpg.NewCollector(tx, "local").RunLogflare(ctx, dsn, observer)
	if len(observer.seen) != 2 {
		t.Fatal("both committed probe streams must be visible")
	}
	now := time.Now().UTC()
	admin := seedActor(t, tx, now, uuid.New())
	admin.PlatformRole = "platform_admin"
	admin.PlatformEpoch = 2
	run(t, tx, `UPDATE identity."user" SET platform_role='platform_admin',platform_epoch=2 WHERE id=?`, admin.ID)
	center := centerpg.NewCenter(tx, "local", time.Now)
	router := gin.New()
	centerhttp.RegisterCenter(router.Group("/api", func(c *gin.Context) { c.Set("principal", admin) }), center, time.Now)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), "GET", "/api/platform/log-center?lookup="+request, nil))
	var result domain.CenterPage
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil {
		t.Fatalf("unexpected admin response %d", w.Code)
	}
	if len(result.Events) != 2 {
		t.Fatalf("want two de-duplicated hops, got %d", len(result.Events))
	}
	seen := map[string]bool{}
	for _, e := range result.Events {
		seen[e.Service] = true
		if e.RequestID != request || e.StatusCode == nil || *e.StatusCode != 502 || e.Outcome != "error" {
			t.Fatal("incorrect request projection", e)
		}
		if e.Service == "backend" && e.Location != "GET /jobs/:id" {
			t.Fatal("route template missing")
		}
		if e.Service == "web" && e.Location != "" {
			t.Fatal("web source accepted untrusted route")
		}
	}
	if !seen["backend"] || !seen["web"] {
		t.Fatal("incorrect service bindings")
	}
}
