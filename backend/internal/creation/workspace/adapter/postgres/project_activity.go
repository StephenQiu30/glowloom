package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// MarkProjectContentChanged must participate in the consumer's already-authorized write transaction.
func (s *Store) MarkProjectContentChanged(ctx context.Context, actor identity.Principal, id uuid.UUID) error {
	if s == nil || s.db == nil {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	if _, ok := s.db.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	if err := s.requireScope(ctx, s.db, actor, true); err != nil {
		return err
	}
	var count int64
	if err := s.db.WithContext(ctx).Table("workspace.project").
		Where("id = ? AND org_id = ? AND owner_scope_id = ? AND NOT is_delete AND status = ?",
			id, actor.OrgID, actor.ScopeID, "active").
		Limit(1).Count(&count).Error; err != nil {
		return err
	}
	if count == 0 {
		return workspacesource.ErrProjectNotFound
	}
	return markProjectActivity(s.db.WithContext(ctx), id, "content")
}

// ApplyCanvasProjectActivity records an already accepted event without
// replacing a newer project activity timestamp or its basis.
func ApplyCanvasProjectActivity(ctx context.Context, tx *gorm.DB, project, document, org uuid.UUID, when time.Time) error {
	db := tx.WithContext(ctx)
	var count int64
	if err := db.Table("workspace.project").
		Where("id = ? AND initial_canvas_id = ? AND org_id = ? AND NOT is_delete", project, document, org).
		Limit(1).Count(&count).Error; err != nil {
		return err
	}
	if count == 0 {
		return nil
	}
	return db.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "project_id"}},
		DoUpdates: clause.Assignments(map[string]any{
			"modified_at": gorm.Expr("EXCLUDED.modified_at"),
			"basis":       gorm.Expr("EXCLUDED.basis"),
		}),
		Where: clause.Where{Exprs: []clause.Expression{
			clause.Expr{SQL: "workspace.project_activity.modified_at < EXCLUDED.modified_at"},
		}},
	}).Create(&projectActivityRecord{
		ProjectID:  project,
		ModifiedAt: when.UTC(),
		Basis:      "content",
	}).Error
}

func markProjectActivity(tx *gorm.DB, id uuid.UUID, basis string) error {
	now, err := readClockTimestamp(tx)
	if err != nil {
		return fmt.Errorf("update project activity: %w", err)
	}
	result := tx.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "project_id"}},
		DoUpdates: clause.Assignments(map[string]any{
			"modified_at": gorm.Expr("GREATEST(workspace.project_activity.modified_at, clock_timestamp())"),
			"basis":       gorm.Expr("EXCLUDED.basis"),
		}),
	}).Create(&projectActivityRecord{
		ProjectID:  id,
		ModifiedAt: now,
		Basis:      basis,
	})
	if result.Error != nil {
		return fmt.Errorf("update project activity: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	return nil
}

func projectMetadataChanged(before, after domain.Project) bool {
	if before.Name != after.Name || before.Description != after.Description {
		return true
	}
	if before.CoverAssetID == nil || after.CoverAssetID == nil {
		return (before.CoverAssetID == nil) != (after.CoverAssetID == nil)
	}
	return *before.CoverAssetID != *after.CoverAssetID
}
