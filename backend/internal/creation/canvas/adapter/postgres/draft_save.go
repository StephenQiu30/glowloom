package postgres

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type nodeInputRow struct {
	NodeID        uuid.UUID        `gorm:"column:node_id"`
	InputRevision int64            `gorm:"column:input_revision"`
	Draft         platformdb.JSONB `gorm:"column:draft"`
	CreatedBy     uuid.UUID        `gorm:"column:created_by"`
}

func (nodeInputRow) TableName() string { return "canvas.node_input" }

type infraOutboxRow struct {
	ID           uuid.UUID        `gorm:"column:id"`
	Topic        string           `gorm:"column:topic"`
	PartitionKey string           `gorm:"column:partition_key"`
	Payload      platformdb.JSONB `gorm:"column:payload"`
}

func (infraOutboxRow) TableName() string { return "infra.outbox" }

func saveInputs(tx *gorm.DB, actor uuid.UUID, inputs []domain.InputSnapshot) error {
	for _, input := range inputs {
		var value any = input.Draft
		if input.Subject != nil {
			value = subjectInput{Kind: "subject", Title: input.Title, Subject: *input.Subject}
		}
		draft, err := json.Marshal(value)
		if err != nil {
			return fmt.Errorf("encode canvas input: %w", err)
		}
		r := tx.Create(&nodeInputRow{
			NodeID:        input.NodeID,
			InputRevision: input.Revision,
			Draft:         platformdb.JSONB(draft),
			CreatedBy:     actor,
		})
		if r.Error != nil {
			return fmt.Errorf("append canvas input: %w", r.Error)
		}
		if r.RowsAffected != 1 {
			return fmt.Errorf("append canvas input: no committed row")
		}
	}
	return nil
}

func savedAudit(tx *gorm.DB, a identityapp.Principal, doc domain.Document, key string) error {
	return savedAuditCount(tx, a, doc, key, len(doc.Nodes))
}

func savedAuditCount(tx *gorm.DB, a identityapp.Principal, doc domain.Document, key string, count int) error {
	id := uuid.New()
	payload, err := json.Marshal(map[string]any{
		"event_id": id, "event_type": "glowloom.audit.recorded", "occurred_at": time.Now().UTC(), "org_id": a.OrgID, "project_id": doc.ProjectID,
		"actor": map[string]any{"kind": "user", "id": a.ID}, "aggregate": map[string]any{"type": "audit", "id": id},
		"data": map[string]any{"action": "canvas.saved", "object": map[string]any{"type": "canvas", "id": doc.ID}, "request_id": key, "after": map[string]any{"revision": doc.Revision, "node_count": count}}})
	if err != nil {
		return fmt.Errorf("encode canvas audit: %w", err)
	}
	r := tx.Create(&infraOutboxRow{
		ID:           id,
		Topic:        "glowloom.audit.recorded",
		PartitionKey: doc.ProjectID.String(),
		Payload:      platformdb.JSONB(payload),
	})
	if r.Error != nil {
		return fmt.Errorf("record canvas audit: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return fmt.Errorf("record canvas audit: no committed row")
	}
	return nil
}

// subjectInput discriminates immutable local-subject facts from generation drafts.
type subjectInput struct {
	Kind    string               `json:"kind"`
	Title   string               `json:"title"`
	Subject domain.SubjectConfig `json:"subject"`
}
