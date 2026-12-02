// Package kafka transports allowlisted request diagnostics through the environment's broker.
package kafka

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/twmb/franz-go/pkg/kgo"
	"go.uber.org/zap"

	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/adapter/kafka"
	inboxapp "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/kafkaconn"
)

// Store commits one source event to the authorized investigation index.
type Store interface {
	StoreRequest(context.Context, domain.RequestEvent) error
}

// Monitor records bounded source metrics.
type Monitor interface {
	Source(string, time.Time, bool, int)
	DeliveryUnconfirmed()
}

// Requests owns one bounded producer, and indexes records in a shared consumer group.
type Requests struct {
	producer       *kafkaconn.Connection
	topic, brokers string
	instance       uuid.UUID
	release        string
	drops          atomic.Int64
	store          Store
	monitor        Monitor
}

// Open validates configuration locally. Broker availability is independent of API startup.
func Open(brokers, env string, store Store, monitor Monitor) (*Requests, error) {
	client, err := kafkaconn.Open(brokers, kgo.MaxBufferedRecords(4096), kgo.RecordDeliveryTimeout(5*time.Second))
	if err != nil {
		return nil, err
	}
	return &Requests{producer: client, topic: "glowloom." + env + ".diagnostics", brokers: brokers, instance: uuid.New(), release: domain.BuildRevision(), store: store, monitor: monitor}, nil
}

// Close releases the bounded Kafka producer.
func (r *Requests) Close() { r.producer.Close() }

func (r *Requests) record(e domain.RequestEvent) (*kgo.Record, error) {
	value, err := json.Marshal(e.SafeFields())
	if err != nil {
		return nil, fmt.Errorf("encode diagnostic event: %w", err)
	}
	return &kgo.Record{Topic: r.topic, Key: []byte(e.Request.String()), Value: value}, nil
}

// Append never waits for a free broker buffer or a Kafka acknowledgement.
func (r *Requests) Append(d domain.DiagnosticRecord) {
	request, err := uuid.Parse(d.RequestID)
	if err != nil {
		r.drops.Add(1)
		return
	}
	pending := r.drops.Swap(0)
	receipt := domain.WebReceipt{
		ID: uuid.New(), Request: request, At: d.Timestamp, Status: d.Status, Duration: int64(d.ElapsedMS),
		Instance: &r.instance, Release: r.release, Dropped: min(pending, 2147483647),
	}
	record, err := r.record(domain.RequestEvent{
		Source: "backend", WebReceipt: receipt, Location: d.Method + " " + d.Route, Trace: d.TraceID, Panic: d.Panic,
	})
	if err != nil {
		r.drops.Add(pending + 1)
		r.monitor.DeliveryUnconfirmed()
		return
	}
	r.producer.Client.TryProduce(context.Background(), record, func(_ *kgo.Record, err error) {
		if err != nil {
			r.drops.Add(pending + 1)
			r.monitor.DeliveryUnconfirmed()
		}
	})
}

// StoreWeb acknowledges Kafka durability; the BFF retries uncertain deliveries with the same ID.
func (r *Requests) StoreWeb(ctx context.Context, w domain.WebReceipt) error {
	if !w.Valid(time.Now()) {
		return domain.ErrInvalidFilter
	}
	rec, err := r.record(domain.RequestEvent{Source: "web", WebReceipt: w})
	if err != nil {
		return err
	}
	limited, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	return r.producer.Client.ProduceSync(limited, rec).FirstErr()
}

// Handle persists one record before the consumer commits its offset.
func (r *Requests) Handle(ctx context.Context, record inboxapp.Record) error {
	var event domain.RequestEvent
	decoder := json.NewDecoder(bytes.NewReader(record.Value))
	decoder.DisallowUnknownFields()
	if len(record.Value) > 2048 || decoder.Decode(&event) != nil || decoder.Decode(&struct{}{}) != io.EOF || (event.Source != "web" && event.Source != "backend") {
		r.monitor.Source("unknown", time.Time{}, false, 1)
		return nil
	}
	limited, cancel := context.WithTimeout(ctx, 3*time.Second)
	err := r.store.StoreRequest(limited, event)
	cancel()
	if errors.Is(err, domain.ErrInvalidFilter) || errors.Is(err, domain.ErrConflict) {
		r.monitor.Source(event.Source, time.Time{}, false, 1)
		return nil
	}
	if err != nil {
		r.monitor.Source(event.Source, time.Time{}, true, 0)
		return fmt.Errorf("index %s diagnostic: %w", event.Source, err)
	}
	r.monitor.Source(event.Source, event.At, time.Since(event.At) > time.Minute, 0)
	return nil
}

// Run rejoins at the committed offset after a storage, fetch, or commit failure.
func (r *Requests) Run(ctx context.Context, logger *zap.Logger) {
	delay := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		reader, err := inbox.NewConsumer(r.brokers, r.topic+".index", []string{r.topic}, r)
		if err == nil {
			err = reader.Run(ctx)
			reader.Close()
		}
		if ctx.Err() != nil {
			return
		}
		if time.Since(started) > time.Minute {
			delay = time.Second
		}
		logger.Warn("diagnostic consumer will rejoin", zap.Duration("retry_in", delay), zap.Error(err))
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = min(delay*2, 30*time.Second)
	}
}
