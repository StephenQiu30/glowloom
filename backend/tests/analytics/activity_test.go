package analytics_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"go.uber.org/zap"

	dc "github.com/StephenQiu30/glowloom-server/backend/internal/datacenter"

	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

func TestRequestAttribution(t *testing.T) {
	tx := analyticsTransaction(t)
	actor := identity.Principal{ID: uuid.New()}
	w := dc.NewCollector("local")
	r := gin.New()
	r.Use(w.Capture(), httpapi.Middleware("http://localhost"))
	r.GET("/api/projects/:pid", func(c *gin.Context) { identityhttp.SetPrincipal(c, actor); c.Status(429) })
	r.GET("/api/platform/data-center/monitoring", func(c *gin.Context) { c.Status(200) })
	r.GET("/api/failed", func(_ *gin.Context) { panic("private context") })
	for _, path := range []string{"/api/projects/secret?key=hidden", "/api/platform/data-center/monitoring", "/api/failed", "/unknown"} {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
		req.Header.Set("X-Glowloom-Screen", "/canvas/private")
		req.Header.Set("X-Actor-ID", uuid.NewString())
		r.ServeHTTP(httptest.NewRecorder(), req)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	w.Run(ctx, tx, zap.NewNop())
	var events []struct {
		ActorID, RequestID *uuid.UUID
		Screen, Endpoint   string
		Status             int
	}
	if err := tx.Table("data_center.activity").Where("environment = ?", "local").Order("status").Find(&events).Error; err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 {
		t.Fatalf("unexpected count %d", len(events))
	}
	first, second := events[0], events[1]
	if first.ActorID == nil || *first.ActorID != actor.ID || first.Screen != "" || first.Endpoint != "GET /api/projects/:pid" || first.RequestID == nil || first.Status != 429 || second.Status != 500 || second.ActorID != nil {
		t.Fatalf("unexpected projection %+v %+v", first, second)
	}
}

func TestPageSignalValidationAndBackpressure(t *testing.T) {
	w := dc.NewCollector("local")
	tx := analyticsTransaction(t)
	actor := seedActor(t, tx, time.Now().UTC(), uuid.New())
	run(t, tx, `UPDATE identity."user" SET platform_role='platform_admin' WHERE id=?`, actor.ID)
	actor.PlatformRole = "platform_admin"
	r := gin.New()
	r.POST("/api/analytics/activity", func(c *gin.Context) { identityhttp.SetPrincipal(c, actor) }, w.Signal)
	valid := `{"id":"` + uuid.NewString() + `","device":"mobile","kind":"lcp","screen":"canvas","value":1250}`
	send := func(s string) int {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/analytics/activity", strings.NewReader(s))
		req.Header.Set("Content-Type", "application/json")
		rw := httptest.NewRecorder()
		r.ServeHTTP(rw, req)
		return rw.Code
	}
	for _, s := range []string{strings.Replace(valid, "canvas", "/private", 1), strings.Replace(valid, "1250", "-1", 1), strings.Replace(valid, "lcp", "http", 1), strings.Replace(valid, "}", `,"actor_id":"forged"}`, 1)} {
		if send(s) != 422 {
			t.Errorf("accepted %s", s)
		}
	}
	if send(valid) != 202 {
		t.Fatal("rejected first sample")
	}
	if send(valid) != 202 {
		t.Fatal("rejected valid sample")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	w.Run(ctx, tx, zap.NewNop())
	var count int64
	if err := tx.Table("data_center.activity").Where("actor_id = ? AND environment = 'local' AND kind = 'lcp' AND elapsed_ms = 1250", actor.ID).Count(&count).Error; err != nil || count != 1 {
		t.Fatalf("expected one deduplicated sample, got %d, %v", count, err)
	}
	// Fill the bounded queue without a consumer. The first rejection must be reflected in monitoring.
	var queued int
	for ; queued <= 4096; queued++ {
		code := send(valid)
		if code == http.StatusServiceUnavailable {
			break
		}
		if code != http.StatusAccepted {
			t.Fatalf("sample %d: unexpected status %d", queued, code)
		}
	}
	store := dc.Store{DB: tx, Activity: w, Clock: time.Now, Environment: "local"}
	report, err := store.Monitoring(t.Context(), actor, url.Values{"domain": {"traffic"}, "group": {"events"}})
	if err != nil || queued != 4096 || report.Queued != queued || report.Dropped != 1 {
		t.Fatalf("unexpected backpressure: accepted %d, report %+v, %v", queued, report, err)
	}
}
