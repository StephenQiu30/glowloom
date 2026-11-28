package realtime

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"

	operationapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	operationdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
)

type operationNotificationProjector interface {
	ProjectTask(context.Context, identity.TaskNotificationInput) error
}

type operationNotifications struct {
	next          inbox.Handler
	notifications operationNotificationProjector
}

// WithOperationNotifications preserves the existing realtime consumer effect,
// then projects completed/failed operations through the account-owned store.
// It adds no topic, queue or consumer group and accepts no public recipients.
func WithOperationNotifications(next inbox.Handler, notifications operationNotificationProjector) inbox.Handler {
	return &operationNotifications{next: next, notifications: notifications}
}

func (h *operationNotifications) Handle(ctx context.Context, record inbox.Record) error {
	if err := h.next.Handle(ctx, record); err != nil {
		return err
	}
	if record.Topic != operationdomain.StatusChangedTopic {
		return nil
	}
	var envelope struct {
		operationapp.WorkflowEvent[uuid.UUID, operationapp.WorkflowStatusData]
		operationapp.WorkflowMetadata
	}
	if err := json.Unmarshal(record.Value, &envelope); err != nil {
		return fmt.Errorf("decode operation notification: %w", err)
	}
	if envelope.EventType != record.Topic || envelope.ProjectID.String() != string(record.Key) || envelope.Aggregate.Type != operationapp.WorkflowAggregateType {
		return identity.ErrInvalidNotification
	}
	if envelope.Data.Status != operationdomain.StatusCompleted && envelope.Data.Status != operationdomain.StatusFailed {
		return nil
	}
	// Historical source envelopes did not declare recipients. Do not infer one
	// from the project, event actor or another owner's database.
	if envelope.RecipientID == nil {
		return nil
	}
	return h.notifications.ProjectTask(ctx, identity.TaskNotificationInput{
		EventID: envelope.EventID, RecipientID: *envelope.RecipientID, OperationID: envelope.Aggregate.ID,
		Status: string(envelope.Data.Status), OccurredAt: envelope.OccurredAt,
	})
}
