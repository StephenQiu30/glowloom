package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// Creation is the saved project intent and its frozen quote presentation.
type Creation struct {
	ID, ScopeID, ActorID, ProjectID, ConfirmKey uuid.UUID
	OwnerKey                                    *string
	Epoch                                       int64
	Source, Draft, Presentation, Actor          []byte
	InputHash, State                            string
	CreatedAt                                   time.Time
}

// ReadCreation retrieves an intent within the caller-authorized scope and project.
func ReadCreation(ctx context.Context, tx *gorm.DB, scope, project, id uuid.UUID) (Creation, error) {
	var row Creation
	err := tx.WithContext(ctx).Table("ai.creation").
		Select("id", "scope_id", "actor_id", "project_id", "confirm_key", "owner_key", "epoch", "source", "draft",
			"presentation", "actor", "input_hash", "state", "created_at").
		Where("id = ? AND scope_id = ? AND project_id = ?", id, scope, project).
		Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return row, domain.ErrForbidden
	}
	return row, err
}

// CreationSlot carries the current intent and the revision of its editor owner.
type CreationSlot struct {
	Epoch      int64
	CreationID *uuid.UUID
}

func creationSlot(ctx context.Context, tx *gorm.DB, actor, project uuid.UUID, owner string) *gorm.DB {
	return tx.WithContext(ctx).Table("ai.creation_slot").
		Where("actor_id = ? AND project_id = ? AND owner_key = ?", actor, project, owner)
}

// ReadCreationSlot reads the editor slot; an uninitialized slot has revision zero.
func ReadCreationSlot(ctx context.Context, tx *gorm.DB, actor, project uuid.UUID, owner string, lock bool) (CreationSlot, error) {
	query := creationSlot(ctx, tx, actor, project, owner).Select("epoch", "creation_id")
	if lock {
		query = query.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	var row CreationSlot
	err := query.Find(&row).Error
	return row, err
}

// CloseCreationAndAdvanceSlot clears the current intent in its locked editor slot.
func CloseCreationAndAdvanceSlot(ctx context.Context, tx *gorm.DB, actor, project, id uuid.UUID, owner string, epoch int64) error {
	if err := tx.WithContext(ctx).Table("ai.creation").Where("id = ?", id).Update("state", "closed").Error; err != nil {
		return err
	}
	return creationSlot(ctx, tx, actor, project, owner).
		Updates(map[string]any{"epoch": epoch, "creation_id": nil}).Error
}

func projectCreations(ctx context.Context, tx *gorm.DB, scope, project uuid.UUID) *gorm.DB {
	return tx.WithContext(ctx).Table("ai.creation").Where("project_id = ? AND scope_id = ?", project, scope).
		Order("created_at DESC").Order("id DESC")
}

// ListRecentCreationIDs returns the latest 100 visible intents.
func ListRecentCreationIDs(ctx context.Context, tx *gorm.DB, scope, project uuid.UUID) ([]uuid.UUID, error) {
	var ids []uuid.UUID
	err := projectCreations(ctx, tx, scope, project).Limit(100).Pluck("id", &ids).Error
	return ids, err
}

// ListShotCreationIDs lists intents for a shot identified by its frozen JSONB source.
func ListShotCreationIDs(ctx context.Context, tx *gorm.DB, scope, project, canvas, board, shot uuid.UUID) ([]uuid.UUID, error) {
	var ids []uuid.UUID
	err := projectCreations(ctx, tx, scope, project).
		Where("source->>'canvas_id' = ? AND source->>'node_id' = ? AND source->>'shot_id' = ?", canvas.String(), board.String(), shot.String()).
		Pluck("id", &ids).Error
	return ids, err
}

// HasRequest reports whether a creation has entered execution.
func HasRequest(ctx context.Context, tx *gorm.DB, id uuid.UUID) (bool, error) {
	var n int64
	err := tx.WithContext(ctx).Table("ai.request").Where("id = ?", id).Count(&n).Error
	return n == 1, err
}

// ReadAccountAvailability reads the current wallet balance for an admitted request.
func ReadAccountAvailability(ctx context.Context, tx *gorm.DB, scope uuid.UUID) (int64, error) {
	var available int64
	err := tx.WithContext(ctx).Table("ai.account").Select("available").Where("scope_id = ?", scope).
		Row().Scan(&available)
	return available, err
}
