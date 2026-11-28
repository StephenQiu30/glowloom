package realtime

import (
	"bytes"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"

	operationapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
	realtime "github.com/StephenQiu30/glowloom-server/backend/internal/infra/realtime/application"
)

func projectOperationStatus(record inbox.Record) (realtime.Event, error) {
	var body operationapp.WorkflowEvent[string, operationapp.WorkflowStatusData]
	if err := json.Unmarshal(record.Value, &body); err != nil {
		return realtime.Event{}, fmt.Errorf("%w: decode: %w", realtime.ErrInvalidEvent, err)
	}
	if body.EventType != record.Topic ||
		body.Aggregate.Type != operationapp.WorkflowAggregateType || string(record.Key) != body.ProjectID ||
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
	if err := body.Data.Status.CanTransitionTo(body.Data.Status); err != nil {
		return realtime.Event{}, fmt.Errorf("%w: %w", realtime.ErrInvalidEvent, err)
	}
	if len(body.Data.Progress) > 0 && bytes.Equal(body.Data.Progress, []byte("null")) {
		body.Data.Progress = nil
	}
	return realtime.Event{
		ID: body.EventID, ProjectID: body.ProjectID, Type: "operation.updated",
		OperationID: body.Aggregate.ID, BatchID: body.Data.BatchID,
		TargetType: body.Data.TargetType, TargetID: body.Data.TargetID,
		Status: string(body.Data.Status), Progress: body.Data.Progress,
	}, nil
}
