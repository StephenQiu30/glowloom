package analytics_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"

	logkafka "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/kafka"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	centerhttp "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/http"
	centerpg "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

// retryProjection interrupts the first write and observes committed redeliveries.
type retryProjection struct {
	store       *centerpg.Collector
	request     uuid.UUID
	interrupted bool
	handled     chan string
}

func (s *retryProjection) StoreRequest(ctx context.Context, event domain.RequestEvent) error {
	if event.Request != s.request {
		return s.store.StoreRequest(ctx, event)
	}
	if !s.interrupted {
		s.interrupted = true
		return errors.New("fixture index temporarily unavailable")
	}
	if err := s.store.StoreRequest(ctx, event); err != nil {
		return err
	}
	select {
	case s.handled <- event.Source:
	case <-ctx.Done():
		return ctx.Err()
	}
	return nil
}

func TestKafkaRequestLookupAfterIndexRecovery(t *testing.T) {
	brokers := os.Getenv("GLOWLOOM_TEST_LOG_KAFKA_BROKERS")
	if brokers == "" {
		t.Skip("requires isolated Kafka with glowloom.diagnostic-ci.diagnostics")
	}
	tx := analyticsTransaction(t)
	// The index writer commits through a separate pool while the lookup uses a scoped transaction.
	pool, err := gorm.Open(postgres.Open(os.Getenv("GLOWLOOM_TEST_ANALYTICS_DSN")), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := pool.DB()
	require.NoError(t, err)
	defer func() { require.NoError(t, sqlDB.Close()) }()
	id := uuid.New()
	request := id.String()
	defer pool.Exec("DELETE FROM log_center.event WHERE environment='diagnostic-ci' AND request_id=?", id)
	store := &retryProjection{store: centerpg.NewCollector(pool, "diagnostic-ci"), request: id, handled: make(chan string, 3)}
	stream, err := logkafka.Open(brokers, "diagnostic-ci", store, centerhttp.NewMonitor())
	require.NoError(t, err)
	defer stream.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 24*time.Second)
	done := make(chan struct{})
	go func() { defer close(done); stream.Run(ctx, zap.NewNop()) }()
	defer func() { cancel(); <-done }()
	receipt := domain.WebReceipt{ID: uuid.New(), Request: id, At: time.Now().UTC(), Status: 502, Duration: 10}
	for range 2 {
		require.NoError(t, stream.StoreWeb(ctx, receipt))
	}
	stream.Append(domain.DiagnosticRecord{Timestamp: receipt.At, RequestID: request, Method: "GET", Route: "/jobs/:id", Status: 502})
	for range 3 {
		select {
		case <-store.handled:
		case <-ctx.Done():
			t.Fatal("consumer did not recover all three deliveries")
		}
	}
	now := time.Now().UTC()
	admin := seedActor(t, tx, now, uuid.New())
	admin.PlatformRole = "platform_admin"
	admin.PlatformEpoch = 2
	run(t, tx, `UPDATE identity."user" SET platform_role='platform_admin',platform_epoch=2 WHERE id=?`, admin.ID)
	center := centerpg.NewCenter(tx, "diagnostic-ci", time.Now)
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
