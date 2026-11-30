package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
)

// ReadProjectModelDefaults uses the caller's authorized project transaction.
// Callers retain their own active or archived project policy.
func (s *Store) ReadProjectModelDefaults(ctx context.Context, projectID, scopeID uuid.UUID) (application.ModelDefaults, error) {
	tx, err := s.modelDefaultsTransaction(ctx)
	if err != nil {
		return application.ModelDefaults{}, err
	}
	defaults := application.ModelDefaults{ProjectID: projectID}
	var raw []byte
	err = tx.Raw(`SELECT revision,default_models FROM workspace.project
		WHERE id=? AND owner_scope_id=? AND NOT is_delete`, projectID, scopeID).Row().Scan(&defaults.Revision, &raw)
	if err != nil {
		return application.ModelDefaults{}, fmt.Errorf("read project default models: %w", err)
	}
	if err := json.Unmarshal(raw, &defaults.DefaultModels); err != nil {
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
	err = tx.Raw(`UPDATE workspace.project SET default_models=?::jsonb,revision=revision+1,update_time=clock_timestamp()
		WHERE id=? AND owner_scope_id=? AND revision=? AND status='active' AND NOT is_delete
		RETURNING revision`, string(raw), defaults.ProjectID, scopeID, defaults.Revision).Row().Scan(&defaults.Revision)
	if errors.Is(err, sql.ErrNoRows) {
		return application.ModelDefaults{}, domain.ErrProjectRevisionConflict
	}
	if err != nil {
		return application.ModelDefaults{}, fmt.Errorf("update project default models: %w", err)
	}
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
