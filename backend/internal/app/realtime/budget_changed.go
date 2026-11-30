package realtime

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"

	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
	realtime "github.com/StephenQiu30/glowloom-server/backend/internal/infra/realtime/application"
)

func projectBudgetChanged(record inbox.Record) (realtime.Event, error) {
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
			Kind string    `json:"kind"`
			ID   uuid.UUID `json:"id"`
		} `json:"actor"`
		Aggregate struct {
			Type     string    `json:"type"`
			ID       uuid.UUID `json:"id"`
			Revision *int64    `json:"revision"`
		} `json:"aggregate"`
		Data struct {
			LimitMicros     *int64 `json:"limit_micros"`
			AvailableMicros *int64 `json:"available_micros"`
			IsOverrun       *bool  `json:"is_overrun"`
		} `json:"data"`
	}
	if err := json.Unmarshal(record.Value, &body); err != nil {
		return realtime.Event{}, fmt.Errorf("%w: decode budget change: %w", realtime.ErrInvalidEvent, err)
	}
	if body.EventID == uuid.Nil || body.OrgID == uuid.Nil || body.ProjectID == uuid.Nil ||
		body.OccurredAt.IsZero() || body.Actor.Kind != "user" || body.Actor.ID == uuid.Nil ||
		body.EventType != record.Topic || string(record.Key) != body.ProjectID.String() ||
		body.Aggregate.Type != "budget" || body.Aggregate.ID == uuid.Nil ||
		body.Aggregate.Revision == nil || *body.Aggregate.Revision < 1 ||
		body.Data.LimitMicros == nil || *body.Data.LimitMicros < 0 ||
		body.Data.AvailableMicros == nil || body.Data.IsOverrun == nil ||
		(*body.Data.AvailableMicros < 0) != *body.Data.IsOverrun ||
		*body.Data.AvailableMicros > *body.Data.LimitMicros {
		return realtime.Event{}, fmt.Errorf("%w: invalid budget change envelope", realtime.ErrInvalidEvent)
	}
	return realtime.Event{
		ID: body.EventID.String(), ProjectID: body.ProjectID.String(), Type: "budget.updated",
		AvailableMicros: *body.Data.AvailableMicros,
	}, nil
}
