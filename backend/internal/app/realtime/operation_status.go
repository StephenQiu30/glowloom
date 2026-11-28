package realtime

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
	realtime "github.com/StephenQiu30/glowloom-server/backend/internal/infra/realtime/application"
)

type operationStatusHandler struct {
	processed realtime.ProcessedStore
	sink      realtime.Sink
}

func newOperationStatusHandler(processed realtime.ProcessedStore, sink realtime.Sink) *operationStatusHandler {
	return &operationStatusHandler{processed: processed, sink: sink}
}

// Handle validates the Kafka route and sends one project invalidation event.
func (h *operationStatusHandler) Handle(ctx context.Context, record inbox.Record) error {
	event, err := projectOperationStatus(record)
	if err != nil {
		return err
	}
	_, err = h.processed.ProcessExternalOnce(ctx, "realtime", event.ID, func(ctx context.Context) error {
		return h.sink.Publish(ctx, event)
	})
	if err != nil {
		return fmt.Errorf("publish realtime event %s: %w", event.ID, err)
	}
	return nil
}

func projectOperationStatus(record inbox.Record) (realtime.Event, error) {
	var body struct {
		EventID   string `json:"event_id"`
		EventType string `json:"event_type"`
		ProjectID string `json:"project_id"`
		Aggregate struct {
			Type string `json:"type"`
			ID   string `json:"id"`
		} `json:"aggregate"`
		Data struct {
			BatchID    string          `json:"batch_id"`
			TargetType string          `json:"target_type"`
			TargetID   string          `json:"target_id"`
			Status     string          `json:"status"`
			Progress   json.RawMessage `json:"progress"`
		} `json:"data"`
	}
	if err := json.Unmarshal(record.Value, &body); err != nil {
		return realtime.Event{}, fmt.Errorf("%w: decode: %w", realtime.ErrInvalidEvent, err)
	}
	if record.Topic != domain.StatusChangedTopic || body.EventType != record.Topic ||
		body.Aggregate.Type != "operation" || string(record.Key) != body.ProjectID ||
		body.Data.TargetType == "" || body.Data.Status == "" {
		return realtime.Event{}, fmt.Errorf("%w: routing or required field mismatch", realtime.ErrInvalidEvent)
	}
	for _, id := range []string{body.EventID, body.ProjectID, body.Aggregate.ID} {
		if _, err := uuid.Parse(id); err != nil {
			return realtime.Event{}, fmt.Errorf("%w: invalid UUID: %w", realtime.ErrInvalidEvent, err)
		}
	}
	for _, id := range []string{body.Data.BatchID, body.Data.TargetID} {
		if id != "" {
			if _, err := uuid.Parse(id); err != nil {
				return realtime.Event{}, fmt.Errorf("%w: invalid optional UUID: %w", realtime.ErrInvalidEvent, err)
			}
		}
	}
	if err := domain.Status(body.Data.Status).CanTransitionTo(domain.Status(body.Data.Status)); err != nil {
		return realtime.Event{}, fmt.Errorf("%w: %w", realtime.ErrInvalidEvent, err)
	}
	if len(body.Data.Progress) > 0 && bytes.Equal(body.Data.Progress, []byte("null")) {
		body.Data.Progress = nil
	}
	return realtime.Event{
		ID: body.EventID, ProjectID: body.ProjectID, Type: "operation.updated",
		OperationID: body.Aggregate.ID, BatchID: body.Data.BatchID,
		TargetType: body.Data.TargetType, TargetID: body.Data.TargetID,
		Status: body.Data.Status, Progress: body.Data.Progress,
	}, nil
}

var _ inbox.Handler = (*operationStatusHandler)(nil)
