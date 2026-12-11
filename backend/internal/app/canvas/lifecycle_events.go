package canvas

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	workspacepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
)

const (
	// AuthorityInvalidationTopic carries Backend access version changes to Canvas.
	AuthorityInvalidationTopic = "glowloom.canvas.authority_invalidated"
	// AuthorityReceiptConsumer identifies the inbox that deduplicates access changes.
	AuthorityReceiptConsumer = "canvas-authority-invalidation"
	// DocumentChangedTopic carries committed Canvas changes back to Backend.
	DocumentChangedTopic = "glowloom.canvas.document_changed"
)

type authorityReceipts interface {
	ProcessOnce(context.Context, string, string, func(context.Context, *gorm.DB) error) (bool, error)
}

// LifecycleEvents applies Canvas boundary events with durable inbox receipts.
type LifecycleEvents struct {
	projects inbox.Handler
	client   *LifecycleClient
	receipts authorityReceipts
}

// NewLifecycleEvents wires the lifecycle event consumer to its storage and owner.
func NewLifecycleEvents(projects inbox.Handler, client *LifecycleClient, receipts authorityReceipts) *LifecycleEvents {
	return &LifecycleEvents{projects: projects, client: client, receipts: receipts}
}

// Handle applies the delivered authority or document event.
func (h *LifecycleEvents) Handle(ctx context.Context, record inbox.Record) error {
	if record.Topic == DocumentChangedTopic {
		return h.projectActivity(ctx, record)
	}
	if record.Topic != AuthorityInvalidationTopic {
		return h.projects.Handle(ctx, record)
	}
	var envelope struct {
		EventID uuid.UUID            `json:"event_id"`
		Type    string               `json:"event_type"`
		Data    app.AuthorityVersion `json:"data"`
	}
	if json.Unmarshal(record.Value, &envelope) != nil || envelope.Type != record.Topic ||
		envelope.EventID == uuid.Nil || string(record.Key) != envelope.Data.Subject.String() {
		return fmt.Errorf("invalid Canvas authority event")
	}
	if _, err := app.OrderedAuthorityVersions([]app.AuthorityVersion{envelope.Data}); err != nil {
		return err
	}
	receipt, err := h.client.Client.InvalidateAuthority(ctx, &pb.AuthorityInvalidationRequest{
		EventId:  envelope.EventID.String(),
		Versions: []*pb.AuthorityVersion{{Kind: envelope.Data.Kind, SubjectId: envelope.Data.Subject.String(), Revision: envelope.Data.Revision}},
	})
	if err != nil {
		return err
	}
	if receipt.GetEventId() != envelope.EventID.String() {
		return app.ErrServiceConflict
	}
	// Record the Canvas acknowledgement after the RPC, outside any source
	// transaction. Kafka replay is safe if this final receipt fails to commit.
	_, err = h.receipts.ProcessOnce(ctx, AuthorityReceiptConsumer, envelope.EventID.String(), func(context.Context, *gorm.DB) error { return nil })
	return err
}

func (h *LifecycleEvents) projectActivity(ctx context.Context, record inbox.Record) error {
	var envelope struct {
		EventID    uuid.UUID `json:"event_id"`
		Type       string    `json:"event_type"`
		OccurredAt time.Time `json:"occurred_at"`
		OrgID      uuid.UUID `json:"org_id"`
		ProjectID  uuid.UUID `json:"project_id"`
		Data       struct {
			DocumentID     uuid.UUID `json:"document_id"`
			ProjectContent bool      `json:"project_content_changed"`
		} `json:"data"`
	}
	if json.Unmarshal(record.Value, &envelope) != nil || envelope.Type != record.Topic ||
		envelope.EventID == uuid.Nil || envelope.ProjectID == uuid.Nil || envelope.OrgID == uuid.Nil ||
		envelope.Data.DocumentID == uuid.Nil || envelope.OccurredAt.IsZero() || string(record.Key) != envelope.ProjectID.String() {
		return fmt.Errorf("invalid Canvas document event")
	}
	if !envelope.Data.ProjectContent {
		return nil
	}
	_, err := h.receipts.ProcessOnce(ctx, "canvas-project-content", envelope.EventID.String(), func(ctx context.Context, tx *gorm.DB) error {
		return workspacepg.ApplyCanvasProjectActivity(ctx, tx, envelope.ProjectID, envelope.Data.DocumentID, envelope.OrgID, envelope.OccurredAt)
	})
	return err
}
