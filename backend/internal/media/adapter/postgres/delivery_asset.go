package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

// DeliveryAssets resolves media evidence after the caller has authorized the project.
type DeliveryAssets struct{ db *gorm.DB }

// NewDeliveryAssets binds media reads to the caller's database snapshot.
func NewDeliveryAssets(db *gorm.DB) *DeliveryAssets { return &DeliveryAssets{db: db} }

// ReadDeliveryAssets returns project-owned media facts without changing their state.
func (r *DeliveryAssets) ReadDeliveryAssets(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID) (map[uuid.UUID]application.DeliveryAsset, error) {
	return r.read(ctx, projectID, ids, false)
}

// LockDeliveryAssets holds the assets and their bound locations while the
// caller confirms or copies historical outputs in the same transaction.
func (r *DeliveryAssets) LockDeliveryAssets(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID) (map[uuid.UUID]application.DeliveryAsset, error) {
	if r == nil || r.db == nil || r.db.Statement == nil {
		return nil, application.ErrUnavailable
	}
	if _, ok := r.db.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return nil, application.ErrUnavailable
	}
	return r.read(ctx, projectID, ids, true)
}

func (r *DeliveryAssets) read(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID, lock bool) (map[uuid.UUID]application.DeliveryAsset, error) {
	if r == nil || r.db == nil || projectID == uuid.Nil {
		return nil, application.ErrUnavailable
	}
	facts := make(map[uuid.UUID]application.DeliveryAsset, len(ids))
	if len(ids) == 0 {
		return facts, nil
	}
	tx := r.db.WithContext(ctx)
	var assets []struct {
		ID                                                   uuid.UUID
		ObjectLocationID, SourceOperationID, ConsentRecordID *uuid.UUID
		ObjectKey                                            string
		Kind                                                 domain.Kind
		Status                                               domain.Status
		ModerationStatus                                     domain.ModerationStatus
		IsDelete, ContainsRealPerson                         bool
		application.ArtifactContent                          `gorm:"embedded"`
	}
	// The JSON projection keeps established archives from before stable object
	// locations readable. A present binding must still prove its exact key.
	query := tx.Table("media.media_asset AS asset").Select(`asset.id,asset.kind,asset.status,asset.moderation_status,asset.is_delete,asset.contains_real_person,
		asset.consent_record_id,asset.source_operation_id,asset.object_key,asset.byte_size AS size_bytes,asset.mime_type,asset.sha256,
		(to_jsonb(asset)->>'object_location_id')::uuid AS object_location_id`).
		Where("asset.project_id=? AND asset.id IN ?", projectID, ids).Order("asset.id")
	if lock {
		query = query.Clauses(clause.Locking{Strength: "SHARE"})
	}
	if err := query.Find(&assets).Error; err != nil {
		return nil, fmt.Errorf("read delivery assets: %w", err)
	}
	var locationIDs []uuid.UUID
	for _, asset := range assets {
		if asset.ObjectLocationID != nil {
			locationIDs = append(locationIDs, *asset.ObjectLocationID)
		}
	}
	locations := make(map[uuid.UUID]*domain.ObjectLocation, len(locationIDs))
	if len(locationIDs) > 0 {
		var rows []objectLocationRow
		query := tx.Where("id IN ?", locationIDs).Order("id")
		if lock {
			query = query.Clauses(clause.Locking{Strength: "SHARE"})
		}
		if err := query.Find(&rows).Error; err != nil {
			return nil, fmt.Errorf("read delivery object locations: %w", err)
		}
		for _, row := range rows {
			location := row.domain()
			locations[row.ID] = &location
		}
	}
	for _, asset := range assets {
		available := !asset.IsDelete && asset.Status == domain.StatusReady &&
			(asset.ObjectLocationID == nil || locations[*asset.ObjectLocationID].Readable(asset.ObjectKey))
		approved := asset.ModerationStatus == domain.ModerationPassed
		facts[asset.ID] = application.DeliveryAsset{
			SourceOperationID: asset.SourceOperationID,
			Content:           asset.ArtifactContent,
			Kind:              asset.Kind,
			Ready:             available && approved,
			Reusable:          available && (approved || asset.ModerationStatus == domain.ModerationSkipped) && !asset.ContainsRealPerson && asset.ConsentRecordID == nil,
		}
	}
	return facts, nil
}
