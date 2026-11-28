package application

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
)

// WorkflowAggregateType identifies operations in versioned workflow events.
const WorkflowAggregateType = "operation"

// WorkflowEvent holds workflow routing and data. Realtime reads IDs as strings
// to preserve their original spelling, while notifications read typed UUIDs.
type WorkflowEvent[ID, Data any] struct {
	EventID   ID                    `json:"event_id"`
	EventType string                `json:"event_type"`
	ProjectID ID                    `json:"project_id"`
	Aggregate WorkflowAggregate[ID] `json:"aggregate"`
	Data      Data                  `json:"data"`
}

// WorkflowAggregate identifies the changed operation.
type WorkflowAggregate[ID any] struct {
	Type string `json:"type"`
	ID   ID     `json:"id"`
}

// WorkflowStatusData is the v1 payload for a status change.
type WorkflowStatusData struct {
	BatchID    string          `json:"batch_id,omitempty"`
	TargetType string          `json:"target_type"`
	TargetID   string          `json:"target_id,omitempty"`
	Status     domain.Status   `json:"status"`
	Progress   json.RawMessage `json:"progress,omitempty"`
}

// WorkflowMetadata carries the source event time and its optional recipient.
type WorkflowMetadata struct {
	OccurredAt  time.Time  `json:"occurred_at"`
	RecipientID *uuid.UUID `json:"recipient_id,omitempty"`
}

// WorkflowPublication is the complete workflow envelope published to Outbox.
type WorkflowPublication[Data any] struct {
	WorkflowEvent[uuid.UUID, Data]
	WorkflowMetadata
	OrgID uuid.UUID     `json:"org_id"`
	Actor WorkflowActor `json:"actor"`
}

// WorkflowActor identifies the actor that produced an event.
type WorkflowActor struct {
	Kind string     `json:"kind"`
	ID   *uuid.UUID `json:"id"`
}
