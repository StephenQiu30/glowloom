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

// CanvasOperationNode points to an admitted operation. It carries no draft,
// prompt, billing data or result. The detail read remains authoritative.
type CanvasOperationNode struct {
	NodeID      uuid.UUID `json:"node_id"`
	OperationID uuid.UUID `json:"operation_id"`
}

// CanvasOperationNodes reads one binding per node, without loading every
// historical quote, request, receipt and media manifest on canvas entry.
func CanvasOperationNodes(ctx context.Context, tx *gorm.DB, scope, project, canvas, node, after uuid.UUID, limit int) ([]CanvasOperationNode, error) {
	rows := make([]CanvasOperationNode, 0)
	q := tx.WithContext(ctx).Table("ai.creation c").
		Select("DISTINCT ON (c.source->>'node_id') c.source->>'node_id' AS node_id, c.id AS operation_id").
		Joins("JOIN ai.request r ON r.id=c.id AND r.scope_id=c.scope_id AND r.project_id=c.project_id").
		Where("c.scope_id=? AND c.project_id=? AND c.source->>'canvas_id'=?", scope, project, canvas.String()).
		Where("c.source->>'row_id' IS NULL AND c.source->>'node_id' IS NOT NULL AND r.state <> 'released'")
	if node != uuid.Nil {
		q = q.Where("c.source->>'node_id'=?", node.String())
	}
	if after != uuid.Nil {
		q = q.Where("c.source->>'node_id'>?", after.String())
	}
	err := q.Order("c.source->>'node_id', c.created_at DESC, c.id DESC").Limit(limit).Scan(&rows).Error
	return rows, err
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

// RecentStudioIDs limits the read before loading authorized task details.
func RecentStudioIDs(ctx context.Context, tx *gorm.DB, scope, project, actor uuid.UUID, canvas, after *uuid.UUID, limit int) ([]uuid.UUID, error) {
	q := projectCreations(ctx, tx, scope, project).Where("actor_id = ?", actor)
	if canvas != nil {
		q = q.Where("source->>'canvas_id' = ?", canvas.String())
	}
	if after != nil {
		anchor := q.Session(&gorm.Session{}).Select("created_at, id").Where("id = ?", *after)
		q = q.Where("(created_at, id) < (?)", anchor)
	}
	var ids []uuid.UUID
	err := q.Limit(limit).Pluck("id", &ids).Error
	return ids, err
}
