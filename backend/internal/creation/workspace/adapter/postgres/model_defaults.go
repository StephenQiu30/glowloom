package postgres

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// ReadProjectModelDefaults uses the caller's authorized project transaction.
// Callers retain their own active or archived project policy.
func (s *Store) ReadProjectModelDefaults(ctx context.Context, projectID, scopeID uuid.UUID) (application.ModelDefaults, error) {
	tx, err := s.modelDefaultsTransaction(ctx)
	if err != nil {
		return application.ModelDefaults{}, err
	}
	defaults := application.ModelDefaults{ProjectID: projectID}
	var row struct {
		Revision      int64
		DefaultModels platformdb.JSONB
	}
	err = tx.Table("workspace.project").
		Select("revision, default_models").
		Where("id = ? AND owner_scope_id = ? AND NOT is_delete", projectID, scopeID).
		Take(&row).Error
	if err != nil {
		return application.ModelDefaults{}, fmt.Errorf("read project default models: %w", err)
	}
	defaults.Revision = row.Revision
	if err := json.Unmarshal(row.DefaultModels, &defaults.DefaultModels); err != nil {
		return application.ModelDefaults{}, fmt.Errorf("decode project default models: %w", err)
	}
	return defaults, nil
}

// ReplaceProjectModelDefaults advances the revision in the authorized writer's
// transaction. Gateway model availability, command receipts and audit remain
// in that transaction at the composition boundary.
func (s *Store) ReplaceProjectModelDefaults(ctx context.Context, scopeID uuid.UUID, defaults application.ModelDefaults) (application.ModelDefaults, error) {
	tx, err := s.modelDefaultsTransaction(ctx)
	if err != nil {
		return application.ModelDefaults{}, err
	}
	raw, err := json.Marshal(defaults.DefaultModels)
	if err != nil {
		return application.ModelDefaults{}, fmt.Errorf("encode project default models: %w", err)
	}
	var updated struct {
		Revision int64
	}
	result := tx.Table("workspace.project").
		Model(&updated).
		Clauses(clause.Returning{Columns: []clause.Column{{Name: "revision"}}}).
		Where("id = ? AND owner_scope_id = ? AND revision = ? AND status = ? AND NOT is_delete",
			defaults.ProjectID, scopeID, defaults.Revision, "active").
		Updates(map[string]any{
			"default_models": platformdb.JSONB(raw),
			"revision":       gorm.Expr("revision + 1"),
			"update_time":    gorm.Expr("clock_timestamp()"),
		})
	if result.Error != nil {
		return application.ModelDefaults{}, fmt.Errorf("update project default models: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return application.ModelDefaults{}, domain.ErrProjectRevisionConflict
	}
	defaults.Revision = updated.Revision
	return defaults, nil
}

func (s *Store) modelDefaultsTransaction(ctx context.Context) (*gorm.DB, error) {
	if s == nil || s.db == nil || s.db.Statement == nil {
		return nil, ErrUnavailable
	}
	if _, ok := s.db.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return nil, ErrUnavailable
	}
	return s.db.WithContext(ctx), nil
}
