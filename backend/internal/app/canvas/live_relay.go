package canvas

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/twmb/franz-go/pkg/kgo"
	"go.uber.org/zap"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/kafkaconn"
)

// CollaborationCommittedTopic carries committed Yjs updates across Canvas replicas.
const CollaborationCommittedTopic = "glowloom.canvas.collaboration_committed"

// ParseCollaborationCommittedDocumentID extracts the target canvas document ID
// from a collaboration_committed outbox record, falling back to the partition key.
func ParseCollaborationCommittedDocumentID(key, value []byte) (uuid.UUID, bool) {
	if len(value) > 0 {
		var envelope struct {
			Data struct {
				DocumentID uuid.UUID `json:"document_id"`
			} `json:"data"`
			Aggregate struct {
				ID uuid.UUID `json:"id"`
			} `json:"aggregate"`
		}
		if json.Unmarshal(value, &envelope) == nil {
			if envelope.Data.DocumentID != uuid.Nil {
				return envelope.Data.DocumentID, true
			}
			if envelope.Aggregate.ID != uuid.Nil {
				return envelope.Aggregate.ID, true
			}
		}
	}
	if len(key) > 0 {
		if id, err := uuid.Parse(string(key)); err == nil && id != uuid.Nil {
			return id, true
		}
	}
	return uuid.Nil, false
}

// RunCollaborationRelay subscribes to cross-replica collaboration commits from
// the latest Kafka offset and wakes local WebSocket watchers immediately.
// Transient broker failures are retried with bounded backoff so local WebSockets
// remain available and continue converging via heartbeat head checks.
func RunCollaborationRelay(ctx context.Context, brokers string, notify func(uuid.UUID), invalidate func(), logger *zap.Logger) {
	if notify == nil || brokers == "" {
		return
	}
	if logger == nil {
		logger = zap.NewNop()
	}
	topics := []string{CollaborationCommittedTopic}
	if invalidate != nil {
		topics = append(topics, AuthorityInvalidationTopic)
	}
	backoff := time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		conn, err := kafkaconn.Open(
			brokers,
			kgo.ConsumeTopics(topics...),
			kgo.ConsumeResetOffset(kgo.NewOffset().AtEnd()),
			kgo.ClientID("glowloom-canvas-live-relay"),
		)
		if err != nil {
			logger.Warn("open Canvas live relay Kafka consumer failed", zap.Error(err), zap.Duration("retry_in", backoff))
			if !waitRelayBackoff(ctx, backoff) {
				return
			}
			backoff = min(backoff*2, 30*time.Second)
			continue
		}
		backoff = time.Second
		pollCollaborationRelay(ctx, conn.Client, notify, invalidate, logger)
		conn.Close()
		if ctx.Err() != nil {
			return
		}
		if !waitRelayBackoff(ctx, backoff) {
			return
		}
		backoff = min(backoff*2, 30*time.Second)
	}
}

func pollCollaborationRelay(ctx context.Context, client *kgo.Client, notify func(uuid.UUID), invalidate func(), logger *zap.Logger) {
	for {
		fetches := client.PollFetches(ctx)
		if ctx.Err() != nil {
			return
		}
		if errs := fetches.Errors(); len(errs) > 0 {
			for _, fe := range errs {
				if errors.Is(fe.Err, context.Canceled) {
					return
				}
				logger.Warn("Canvas live relay fetch error", zap.String("topic", fe.Topic), zap.Int32("partition", fe.Partition), zap.Error(fe.Err))
			}
			// Re-open consumer after transient metadata/partition errors.
			return
		}
		// Every gateway is a separate consumer. A lifecycle RPC may land
		// elsewhere. Coalesce invalidations and re-read actual authority.
		changed := false
		fetches.EachRecord(func(record *kgo.Record) {
			if record.Topic == AuthorityInvalidationTopic {
				changed = true
				return
			}
			if docID, ok := ParseCollaborationCommittedDocumentID(record.Key, record.Value); ok {
				notify(docID)
			}
		})
		if changed && invalidate != nil {
			invalidate()
		}
	}
}

func waitRelayBackoff(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
