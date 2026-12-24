package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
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
	tx := s.tx.WithContext(ctx)
	docIDs := func() *gorm.DB {
		return tx.Session(&gorm.Session{NewDB: true}).Table("canvas.document").Select("id").Where("project_id = ?", project)
	}
	steps := []func() error{
		func() error {
			return tx.Table("canvas.assistant_session").Where("project_id = ?", project).Updates(map[string]any{
				"title":    "已删除会话",
				"turns":    platformdb.JSONB("[]"),
				"revision": gorm.Expr("revision + 1"),
			}).Error
		},
		func() error { return tx.Table("canvas.edge").Where("document_id IN (?)", docIDs()).Delete(nil).Error },
		func() error { return tx.Table("canvas.node").Where("document_id IN (?)", docIDs()).Delete(nil).Error },
		func() error {
			return tx.Table("canvas.command_log").Where("document_id IN (?)", docIDs()).Updates(map[string]any{
				"commands":  platformdb.JSONB("[]"),
				"is_delete": true,
			}).Error
		},
		func() error {
			return tx.Table("canvas.save_receipt").Where("document_id IN (?)", docIDs()).
				Update("response_body", platformdb.JSONB(`{"retention_expired":true}`)).Error
		},
		func() error {
			return tx.Table("canvas.document").Where("project_id = ?", project).Updates(map[string]any{
				"is_delete": true,
				"name":      "已删除画布",
				"scope":     platformdb.JSONB("{}"),
				"viewport":  platformdb.JSONB("{}"),
			}).Error
		},
	}
	for _, step := range steps {
		if err := step(); err != nil {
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
		if err := tx.Table("canvas.project_registration").
			Select("state").
			Where("project_id = ? AND org_id = ? AND scope_id = ? AND canvas_id = ?", project, org, scope, main).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Row().Scan(&state); err != nil {
			return err
		}
		if state == "aborted" {
			return nil
		}
		var lockedDocs []uuid.UUID
		if err := tx.Table("canvas.document").
			Select("id").
			Where("project_id = ?", project).
			Order("id").
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&lockedDocs).Error; err != nil {
			return err
		}
		docIDs := func() *gorm.DB {
			return tx.Session(&gorm.Session{NewDB: true}).Table("canvas.document").Select("id").Where("project_id = ?", project)
		}
		for _, table := range []string{"collab_version", "collab_control_receipt", "collab_receipt", "collab_update", "collab_field_version", "collab_document", "collab_checkpoint", "director_recovery", "mcp_call_receipt"} {
			if err := tx.Table("canvas."+table).Where("document_id IN (?)", docIDs()).Delete(nil).Error; err != nil {
				return err
			}
		}
		if err := NewProjectRetentionStore(tx).ClearProjectContent(ctx, project); err != nil {
			return err
		}
		return tx.Table("canvas.project_registration").
			Where("project_id = ?", project).
			Updates(map[string]any{"state": "aborted", "name": "已删除画布"}).Error
	})
}
