package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// LockReadyOutput holds the ready output through the dependent Media validation.
func LockReadyOutput(ctx context.Context, tx *gorm.DB, request, asset uuid.UUID) (DeliveryOutput, bool, error) {
	var row DeliveryOutput
	q := deliveryOutput(ctx, tx, request).Select("kind", "sha256").
		Where("asset_id = ? AND state = ?", asset, "ready").
		Clauses(clause.Locking{Strength: "SHARE"}).Find(&row)
	return row, q.RowsAffected == 1, q.Error
}

// Publication is the immutable selection and metadata for a public work.
type Publication struct {
	ID, ActorID, ScopeID, ProjectID, RequestID, AssetID uuid.UUID
	Title, Description                                  string
	Prompt                                              *string
	CreatedAt                                           time.Time
}

// SavePublication returns the original work's ID if the actor already published this request.
func SavePublication(ctx context.Context, tx *gorm.DB, work Publication) (uuid.UUID, error) {
	insert := tx.WithContext(ctx).Table("ai.work").
		Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "actor_id"}, {Name: "request_id"}}, DoNothing: true}).
		Create(map[string]any{
			"id": work.ID, "actor_id": work.ActorID, "scope_id": work.ScopeID, "project_id": work.ProjectID,
			"request_id": work.RequestID, "asset_id": work.AssetID, "title": work.Title, "description": work.Description, "prompt": work.Prompt,
		})
	if insert.Error != nil {
		return uuid.Nil, insert.Error
	}
	// Read the winner in a fresh statement, including after a concurrent insert.
	var row struct{ ID uuid.UUID }
	err := tx.WithContext(ctx).Table("ai.work").Select("id").Where("actor_id = ? AND request_id = ?", work.ActorID, work.RequestID).
		Take(&row).Error
	return row.ID, err
}

// PublishedOutput is the selected work and its current delivery proof.
type PublishedOutput struct {
	Publication        `gorm:"embedded"`
	OutputKind, SHA256 string
}

// ReadPublishedOutput reads the work and formal output within the caller's snapshot.
// projects projects the IDs eligible for viewing according to Workspace.
func ReadPublishedOutput(ctx context.Context, tx, projects *gorm.DB, id uuid.UUID) (PublishedOutput, bool, error) {
	var row PublishedOutput
	err := tx.WithContext(ctx).Table("ai.work AS w").
		Select("w.id, w.title, w.description, w.prompt, w.created_at, w.project_id, w.request_id, w.asset_id, o.kind AS output_kind, o.sha256").
		Joins("JOIN (?) AS p ON p.id = w.project_id", projects).
		Joins("JOIN ai.request r ON r.id = w.request_id AND r.project_id = w.project_id AND r.state = ?", "settled").
		Joins("JOIN ai.output o ON o.request_id = r.id AND o.asset_id = w.asset_id AND o.state = ?", "ready").
		Where("w.id = ?", id).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return row, false, nil
	}
	return row, err == nil, err
}
