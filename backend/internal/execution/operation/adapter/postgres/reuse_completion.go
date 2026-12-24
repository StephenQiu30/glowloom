package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

// CopyReuseOutputsInTransaction locks and rechecks the completed source, then
// adds new output rows pointing at the same media assets. The caller must keep
// tx open through zero-cost settlement and the terminal Operation write.
func (s *Store) CopyReuseOutputsInTransaction(ctx context.Context, tx *gorm.DB, operationID uuid.UUID) error {
	if err := s.requireWorker(tx, operationID, true); err != nil {
		return err
	}
	if s == nil || s.db == nil || tx == nil {
		return ErrUnavailable
	}
	if operationID == uuid.Nil {
		return application.ErrReuseSourceUnavailable
	}
	tx = tx.WithContext(ctx)
	var row struct {
		ID           uuid.UUID
		ProjectID    uuid.UUID
		ReusedFromID *uuid.UUID
		InputHash    string
		OutputCount  int32
		Status       string
	}
	result := tx.Table("operation.operation").
		Select("id, project_id, reused_from_id, input_hash, output_count, status").
		Where("id = ? AND NOT is_delete", operationID).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&row)
	if result.Error != nil {
		return fmt.Errorf("lock reuse operation: %w", result.Error)
	}
	if result.RowsAffected != 1 || row.Status != "confirmed" || row.ReusedFromID == nil {
		return application.ErrReuseSourceUnavailable
	}
	var existing, calls int64
	if err := tx.Table("operation.operation_output").
		Where("project_id = ? AND operation_id = ?", row.ProjectID, operationID).
		Count(&existing).Error; err != nil {
		return fmt.Errorf("check existing reused outputs: %w", err)
	}
	if err := tx.Table("operation.provider_call").
		Where("project_id = ? AND operation_id = ? AND NOT is_delete", row.ProjectID, operationID).
		Count(&calls).Error; err != nil {
		return fmt.Errorf("check reuse provider calls: %w", err)
	}
	if existing != 0 || calls != 0 {
		return application.ErrReuseSourceUnavailable
	}
	outputs, available, err := s.lockReusableSourceOutputs(tx, reuseSourceIdentity{
		ID: row.ID, ProjectID: row.ProjectID, SourceID: *row.ReusedFromID,
		InputHash: row.InputHash, OutputCount: row.OutputCount,
	})
	if err != nil {
		return err
	}
	if !available {
		return application.ErrReuseSourceUnavailable
	}
	for _, output := range outputs {
		insert := tx.Table("operation.operation_output").Create(map[string]any{
			"id":                uuid.New(),
			"project_id":        row.ProjectID,
			"operation_id":      operationID,
			"seq_no":            output.SeqNo,
			"kind":              output.Kind,
			"media_asset_id":    output.MediaAssetID,
			"json_payload":      nullableJSONB(output.JSONPayload),
			"moderation_status": output.ModerationStatus,
			"moderation_reason": output.ModerationReason,
		})
		if insert.Error != nil {
			return fmt.Errorf("copy reusable output %d: %w", output.SeqNo, insert.Error)
		}
		if insert.RowsAffected != 1 {
			return fmt.Errorf("copy reusable output %d: wrote %d rows", output.SeqNo, insert.RowsAffected)
		}
	}
	return nil
}
