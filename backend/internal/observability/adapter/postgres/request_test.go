package postgres

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

func TestRequestPanicAfterResponse(t *testing.T) {
	now := time.Now()
	source := domain.RequestEvent{WebReceipt: domain.WebReceipt{ID: uuid.New(), Request: uuid.New(), At: now, Status: 200}, Source: "backend", Panic: true, Location: "GET /orders?token=private", Trace: "raw-private-data"}
	row, ok := requestRow(source, "test", now)
	if !ok || row.Outcome != "error" || row.StatusCode != 200 || row.Location != "" || row.TraceID != nil {
		t.Fatal("incorrect or unsafe panic projection")
	}
	source.Source = "web"
	row, ok = requestRow(source, "test", now)
	if !ok || row.Outcome != "ok" {
		t.Fatal("web accepted backend-only panic field")
	}
}
