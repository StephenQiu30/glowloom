package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// ProjectRetentionStore clears graph payloads inside a workspace-owned expired
// project transaction. Document identities and command/receipt metadata remain.
type ProjectRetentionStore struct{ tx *gorm.DB }

// NewProjectRetentionStore binds the caller's locked retention transaction.
func NewProjectRetentionStore(tx *gorm.DB) *ProjectRetentionStore {
	return &ProjectRetentionStore{tx: tx}
}

// ClearProjectContent removes private graph payloads, never media entities/blobs.
func (s *ProjectRetentionStore) ClearProjectContent(ctx context.Context, project uuid.UUID) error {
	if s == nil || s.tx == nil || project == uuid.Nil {
		return fmt.Errorf("invalid canvas retention binding")
	}
	statements := []string{
		`UPDATE canvas.assistant_session SET title='已删除会话',turns='[]'::jsonb,revision=revision+1 WHERE project_id=?`,
		`DELETE FROM canvas.edge WHERE document_id IN (SELECT id FROM canvas.document WHERE project_id=?)`,
		`DELETE FROM canvas.node WHERE document_id IN (SELECT id FROM canvas.document WHERE project_id=?)`,
		`UPDATE canvas.command_log SET commands='[]'::jsonb,is_delete=true WHERE document_id IN (SELECT id FROM canvas.document WHERE project_id=?)`,
		`UPDATE canvas.save_receipt SET response_body='{"retention_expired":true}'::jsonb WHERE document_id IN (SELECT id FROM canvas.document WHERE project_id=?)`,
		`UPDATE canvas.document SET is_delete=true,name='已删除画布',scope='{}'::jsonb,viewport='{}'::jsonb WHERE project_id=?`,
	}
	for _, statement := range statements {
		if err := s.tx.WithContext(ctx).Exec(statement, project).Error; err != nil {
			return fmt.Errorf("clear expired canvas payload: %w", err)
		}
	}
	return nil
}

// ClearExpiredProject retires the binding and clears private collaboration data
// before removing its graph. Duplicate deliveries see the same retired binding.
func (s *Store) ClearExpiredProject(ctx context.Context, project, org, scope, main uuid.UUID) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var state string
		if err := tx.Raw(`SELECT state FROM canvas.project_registration WHERE project_id=? AND org_id=? AND scope_id=? AND canvas_id=? FOR UPDATE`, project, org, scope, main).Row().Scan(&state); err != nil {
			return err
		}
		if state == "aborted" {
			return nil
		}
		if err := tx.Exec(`SELECT id FROM canvas.document WHERE project_id=? ORDER BY id FOR UPDATE`, project).Error; err != nil {
			return err
		}
		for _, table := range []string{"collab_version", "collab_control_receipt", "collab_receipt", "collab_update", "collab_field_version", "collab_document", "collab_checkpoint", "director_recovery", "mcp_call_receipt"} {
			if err := tx.Exec("DELETE FROM canvas."+table+" WHERE document_id IN (SELECT id FROM canvas.document WHERE project_id=?)", project).Error; err != nil {
				return err
			}
		}
		if err := NewProjectRetentionStore(tx).ClearProjectContent(ctx, project); err != nil {
			return err
		}
		return tx.Exec(`UPDATE canvas.project_registration SET state='aborted',name='已删除画布' WHERE project_id=?`, project).Error
	})
}
