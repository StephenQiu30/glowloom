package postgres

import (
	"context"
	"database/sql"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type mcpCallReceiptRow struct {
	RunID        uuid.UUID        `gorm:"column:run_id"`
	SubmissionID uuid.UUID        `gorm:"column:submission_id"`
	CallID       string           `gorm:"column:call_id"`
	ActorID      uuid.UUID        `gorm:"column:actor_id"`
	DocumentID   uuid.UUID        `gorm:"column:document_id"`
	InputSHA256  string           `gorm:"column:input_sha256"`
	Receipt      platformdb.JSONB `gorm:"column:receipt"`
}

func (mcpCallReceiptRow) TableName() string { return "canvas.mcp_call_receipt" }

// MCPCallKey identifies one invocation within its original Run and submission.
type MCPCallKey struct {
	RunID, SubmissionID uuid.UUID
	CallID              string
}

// LockMCPCall serializes acceptance of one invocation in the Canvas transaction.
func LockMCPCall(ctx context.Context, tx *gorm.DB, key MCPCallKey) error {
	lockID := "canvas-mcp/" + key.RunID.String() + "/" + key.SubmissionID.String() + "/" + key.CallID
	// PostgreSQL-only pg_advisory_xact_lock primitive cannot be expressed with GORM query builders.
	return tx.WithContext(ctx).Exec("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", lockID).Error
}

// ReadMCPReceipt returns the original receipt only for the same authority and input.
func ReadMCPReceipt(ctx context.Context, tx *gorm.DB, key MCPCallKey, actorID, documentID uuid.UUID, inputHash string) ([]byte, error) {
	var digest string
	var actor, document uuid.UUID
	var receipt []byte
	err := tx.WithContext(ctx).Table("canvas.mcp_call_receipt").
		Select("input_sha256, receipt, actor_id, document_id").
		Where("run_id = ? AND submission_id = ? AND call_id = ?", key.RunID, key.SubmissionID, key.CallID).
		Row().Scan(&digest, &receipt, &actor, &document)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, application.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if actor != actorID || document != documentID || digest != inputHash {
		return nil, application.ErrServiceConflict
	}
	return receipt, nil
}

// SaveMCPReceipt records accepted work in the transaction that writes the graph.
func SaveMCPReceipt(ctx context.Context, tx *gorm.DB, key MCPCallKey, actorID, documentID uuid.UUID, inputHash string, receipt []byte) error {
	write := tx.WithContext(ctx).Create(&mcpCallReceiptRow{
		RunID:        key.RunID,
		SubmissionID: key.SubmissionID,
		CallID:       key.CallID,
		ActorID:      actorID,
		DocumentID:   documentID,
		InputSHA256:  inputHash,
		Receipt:      platformdb.JSONB(receipt),
	})
	if write.Error != nil {
		return write.Error
	}
	if write.RowsAffected != 1 {
		return application.ErrServiceConflict
	}
	return nil
}
