package realtime

import (
	"bytes"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"

	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
	realtime "github.com/StephenQiu30/glowloom-server/backend/internal/infra/realtime/application"
)

func projectBillingSettled(record inbox.Record) (realtime.Event, error) {
	if len(record.Value) == 0 || len(record.Value) > maxProjectEventPayloadSize {
		return realtime.Event{}, fmt.Errorf("%w: topic or payload size", realtime.ErrInvalidEvent)
	}
	var body struct {
		EventID    uuid.UUID `json:"event_id"`
		EventType  string    `json:"event_type"`
		OccurredAt time.Time `json:"occurred_at"`
		OrgID      uuid.UUID `json:"org_id"`
		ProjectID  uuid.UUID `json:"project_id"`
		Actor      struct {
			Kind string     `json:"kind"`
			ID   *uuid.UUID `json:"id"`
		} `json:"actor"`
		Aggregate struct {
			Type string    `json:"type"`
			ID   uuid.UUID `json:"id"`
		} `json:"aggregate"`
		Data struct {
			OperationID     uuid.UUID       `json:"operation_id"`
			AvailableMicros json.RawMessage `json:"available_micros"`
			BudgetOverrun   *bool           `json:"budget_overrun"`
		} `json:"data"`
	}
	if err := json.Unmarshal(record.Value, &body); err != nil {
		return realtime.Event{}, fmt.Errorf("%w: decode billing settlement: %w", realtime.ErrInvalidEvent, err)
	}
	if body.EventID == uuid.Nil || body.OrgID == uuid.Nil || body.ProjectID == uuid.Nil ||
		body.OccurredAt.IsZero() || body.Actor.Kind != "system" || body.Actor.ID != nil ||
		body.EventType != record.Topic || string(record.Key) != body.ProjectID.String() ||
		body.Aggregate.Type != "operation" || body.Aggregate.ID == uuid.Nil ||
		body.Data.OperationID != body.Aggregate.ID || body.Data.BudgetOverrun == nil {
		return realtime.Event{}, fmt.Errorf("%w: invalid billing settlement envelope", realtime.ErrInvalidEvent)
	}
	if len(body.Data.AvailableMicros) == 0 {
		// Events written before the balance field existed still invalidate the project.
		return realtime.Event{ID: body.EventID.String(), ProjectID: body.ProjectID.String(), Type: "resync"}, nil
	}
	if bytes.Equal(bytes.TrimSpace(body.Data.AvailableMicros), []byte("null")) {
		return realtime.Event{}, fmt.Errorf("%w: null settlement balance", realtime.ErrInvalidEvent)
	}
	var availableMicros int64
	if err := json.Unmarshal(body.Data.AvailableMicros, &availableMicros); err != nil {
		return realtime.Event{}, fmt.Errorf("%w: decode settlement balance: %w", realtime.ErrInvalidEvent, err)
	}
	if (availableMicros < 0) != *body.Data.BudgetOverrun {
		return realtime.Event{}, fmt.Errorf("%w: inconsistent settlement balance", realtime.ErrInvalidEvent)
	}
	return realtime.Event{
		ID: body.EventID.String(), ProjectID: body.ProjectID.String(), Type: "budget.updated",
		AvailableMicros: availableMicros,
	}, nil
}
