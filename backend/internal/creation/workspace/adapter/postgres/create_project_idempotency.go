package postgres

import (
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func lockProjectCreation(tx *gorm.DB, actor, key uuid.UUID) error {
	if err := advisoryLockKeyed(tx, 69360, actor.String()+":"+key.String()); err != nil {
		return fmt.Errorf("lock project creation key: %w", err)
	}
	return nil
}

func replayProjectCreation(tx *gorm.DB, actor identityapp.Principal, request workspacesource.ProjectCreationRequest, saved *domain.Project) (bool, error) {
	if err := lockProjectCreation(tx, actor.ID, request.Key); err != nil {
		return false, err
	}
	var row struct {
		RequestHash  string
		ResponseBody platformdb.JSONB
	}
	result := tx.Table("workspace.project_creation_receipt").
		Select("request_hash, response_body").
		Where("actor_id = ? AND idem_key = ?", actor.ID, request.Key.String()).
		Scan(&row)
	if result.Error != nil {
		return false, fmt.Errorf("read project creation receipt: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return false, nil
	}
	if row.RequestHash != request.Hash {
		return false, workspacesource.ErrIdempotencyConflict
	}
	if err := json.Unmarshal(row.ResponseBody, saved); err != nil {
		return false, fmt.Errorf("decode project creation receipt: %w", err)
	}
	if saved.ID == uuid.Nil || saved.OrgID != actor.OrgID || saved.OwnerID != actor.ID || saved.CanvasID == uuid.Nil {
		return false, workspacesource.ErrInvalidCreateProject
	}
	// Recheck visibility even for a replay. Later edits never replace the first
	// response, but a deleted or moved project cannot be disclosed from a receipt.
	var visible int
	result = tx.Table("workspace.project").
		Select("1").
		Where("id = ? AND org_id = ? AND owner_scope_id = ? AND NOT is_delete", saved.ID, actor.OrgID, actor.ScopeID).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&visible)
	if result.Error != nil {
		return false, fmt.Errorf("authorize project creation replay: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return false, ErrProjectNotFound
	}
	return true, nil
}

func recordProjectCreation(tx *gorm.DB, actor identityapp.Principal, request workspacesource.ProjectCreationRequest, saved domain.Project) error {
	body, err := json.Marshal(saved)
	if err != nil {
		return fmt.Errorf("encode project creation receipt: %w", err)
	}
	result := tx.Select("actor_id", "idem_key", "request_hash", "project_id", "response_body").
		Create(&projectCreationReceiptRecord{
			ActorID:      actor.ID,
			IdemKey:      request.Key,
			RequestHash:  request.Hash,
			ProjectID:    saved.ID,
			ResponseBody: platformdb.JSONB(body),
		})
	if result.Error != nil {
		return fmt.Errorf("record project creation receipt: %w", result.Error)
	}
	return nil
}
