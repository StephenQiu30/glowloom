package postgres

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestLogflarePanicAfterResponse(t *testing.T) {
	now := time.Now()
	source := rawLog{ID: uuid.New(), Request: uuid.New(), At: now, Message: "glowloom.http", Status: 200, Panic: true, Location: "GET /orders?token=private", Trace: "raw-private-data"}
	row, ok := source.row("backend", "test", now)
	if !ok || row.Outcome != "error" || row.StatusCode != 200 || row.Location != "" || row.TraceID != nil {
		t.Fatal("incorrect or unsafe panic projection")
	}
	row, ok = source.row("web", "test", now)
	if !ok || row.Outcome != "ok" {
		t.Fatal("web accepted backend-only panic field")
	}
}
