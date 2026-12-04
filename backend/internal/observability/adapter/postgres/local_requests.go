package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"go.uber.org/zap"

	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

// LocalRequests indexes request completions without blocking the HTTP handler.
type LocalRequests struct {
	store *Collector
	queue chan domain.DiagnosticRecord
}

// NewLocalRequests creates the bounded queue used by the local request collector.
func NewLocalRequests(store *Collector) *LocalRequests {
	return &LocalRequests{store: store, queue: make(chan domain.DiagnosticRecord, 1024)}
}

// Append queues a completion when capacity is available.
func (r *LocalRequests) Append(record domain.DiagnosticRecord) {
	select {
	case r.queue <- record:
	default:
	}
}

// Run persists queued completions until ctx is canceled.
func (r *LocalRequests) Run(ctx context.Context, logger *zap.Logger) {
	instance, release := uuid.New(), domain.BuildRevision()
	for ctx.Err() == nil {
		select {
		case <-ctx.Done():
			return
		case d := <-r.queue:
			request, err := uuid.Parse(d.RequestID)
			if err != nil {
				continue
			}
			limited, cancel := context.WithTimeout(ctx, 3*time.Second)
			err = r.store.StoreRequest(limited, domain.RequestEvent{
				Source: "backend", Location: d.Method + " " + d.Route, Trace: d.TraceID, Panic: d.Panic,
				WebReceipt: domain.WebReceipt{ID: uuid.New(), Request: request, At: d.Timestamp, Status: d.Status, Duration: int64(d.ElapsedMS), Instance: &instance, Release: release},
			})
			cancel()
			if err != nil && ctx.Err() == nil {
				logger.Warn("local diagnostic indexing failed")
			}
		}
	}
}
