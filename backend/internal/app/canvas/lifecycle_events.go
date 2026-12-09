package canvas

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
)

const (
	AuthorityInvalidationTopic = "glowloom.canvas.authority_invalidated"
	AuthorityReceiptConsumer   = "canvas-authority-invalidation"
)

type authorityReceipts interface {
	ProcessOnce(context.Context, string, string, func(context.Context, *gorm.DB) error) (bool, error)
}

type LifecycleEvents struct {
	projects inbox.Handler
	client   *LifecycleClient
	receipts authorityReceipts
}

func NewLifecycleEvents(projects inbox.Handler, client *LifecycleClient, receipts authorityReceipts) *LifecycleEvents {
	return &LifecycleEvents{projects: projects, client: client, receipts: receipts}
}

func (h *LifecycleEvents) Handle(ctx context.Context, record inbox.Record) error {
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
