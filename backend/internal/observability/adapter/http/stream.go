package http

import (
	"context"
	"os"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"

	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

// Stream emits only the contract consumed by Vector, independently of application log levels.
type Stream struct {
	log   *zap.Logger
	queue chan domain.DiagnosticRecord
	drops atomic.Int64
}

// NewStream creates the bounded queue and its dedicated output encoder.
func NewStream() *Stream {
	enc := zapcore.NewJSONEncoder(zapcore.EncoderConfig{MessageKey: "event"})
	logger := zap.New(zapcore.NewCore(enc, zapcore.Lock(os.Stdout), zap.InfoLevel)).With(zap.String("instance_id", uuid.NewString()))
	if revision := domain.BuildRevision(); revision != "" {
		logger = logger.With(zap.String("release_id", revision))
	}
	return &Stream{log: logger, queue: make(chan domain.DiagnosticRecord, 4096)}
}

// Append records a completion without performing I/O on the request goroutine.
func (s *Stream) Append(r domain.DiagnosticRecord) {
	select {
	case s.queue <- r:
	default:
		s.drops.Add(1)
	}
}

// Run keeps stdout backpressure outside the business request.
func (s *Stream) Run(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case r := <-s.queue:
			s.log.Info("glowloom.http",
				zap.Int64("source_drops", s.drops.Swap(0)),
				zap.String("event_id", uuid.NewString()), zap.String("request_id", r.RequestID),
				zap.String("trace_id", r.TraceID), zap.String("occurred_at", r.Timestamp.UTC().Format(time.RFC3339Nano)),
				zap.Bool("panic", r.Panic), zap.Int("status", r.Status), zap.Int64("duration_ms", int64(r.ElapsedMS)),
				zap.String("location", r.Method+" "+r.Route),
			)
		}
	}
}
