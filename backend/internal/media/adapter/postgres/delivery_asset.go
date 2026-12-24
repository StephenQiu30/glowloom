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

// HasVideoReference reports whether an authorized set of frozen references includes video.
func HasVideoReference(ctx context.Context, tx *gorm.DB, ids []uuid.UUID) (bool, error) {
	var marker int
	res := tx.WithContext(ctx).
		Table("media.media_asset").
		Select("1").
		Where("id IN ? AND kind = ?", ids, domain.KindVideo).
		Limit(1).
		Scan(&marker)
	return res.RowsAffected > 0, res.Error
}

// DeliveryAssets resolves media evidence after the caller has authorized the project.
type DeliveryAssets struct{ db *gorm.DB }

// NewDeliveryAssets binds media reads to the caller's database snapshot.
func NewDeliveryAssets(db *gorm.DB) *DeliveryAssets { return &DeliveryAssets{db: db} }

// ReadDeliveryAssets returns project-owned media facts without changing their state.
func (r *DeliveryAssets) ReadDeliveryAssets(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID) (map[uuid.UUID]application.DeliveryAsset, error) {
	return r.read(ctx, projectID, ids, uuid.Nil, false)
}

// LockDeliveryAssets holds the assets and their bound locations while the
// caller confirms or copies historical outputs in the same transaction.
func (r *DeliveryAssets) LockDeliveryAssets(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID) (map[uuid.UUID]application.DeliveryAsset, error) {
	if r == nil || !hasMediaTransaction(r.db) {
		return nil, application.ErrUnavailable
	}
	return r.read(ctx, projectID, ids, uuid.Nil, true)
}

// ReadGatewayDeliveryAsset verifies a formal output's provenance and readable bytes.
func (r *DeliveryAssets) ReadGatewayDeliveryAsset(ctx context.Context, output application.GatewayDeliveryIdentity) (application.DeliveryAsset, bool, error) {
	return r.gatewayAsset(ctx, output, false)
}

// LockGatewayDeliveryAsset keeps the asset and physical location stable until publication commits.
func (r *DeliveryAssets) LockGatewayDeliveryAsset(ctx context.Context, output application.GatewayDeliveryIdentity) (application.DeliveryAsset, bool, error) {
	if r == nil || !hasMediaTransaction(r.db) {
		return application.DeliveryAsset{}, false, application.ErrUnavailable
	}
	return r.gatewayAsset(ctx, output, true)
}

func (r *DeliveryAssets) gatewayAsset(ctx context.Context, output application.GatewayDeliveryIdentity, lock bool) (application.DeliveryAsset, bool, error) {
	if output.RequestID == uuid.Nil || output.AssetID == uuid.Nil || output.Kind == "" || output.SHA256 == "" {
		return application.DeliveryAsset{}, false, nil
	}
	facts, err := r.read(ctx, output.ProjectID, []uuid.UUID{output.AssetID}, output.RequestID, lock)
	if err != nil {
		return application.DeliveryAsset{}, false, err
	}
	asset := facts[output.AssetID]
	// Gateway outputs have archived bytes at a bound physical location.
	if !asset.Ready || asset.Location == nil || asset.Kind != output.Kind || asset.Content.SHA256 != output.SHA256 {
		return application.DeliveryAsset{}, false, nil
	}
	return asset, true, nil
}

func (r *DeliveryAssets) read(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID, requestID uuid.UUID, lock bool) (map[uuid.UUID]application.DeliveryAsset, error) {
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
		Revision                                             int64
		Status                                               domain.Status
		ModerationStatus                                     domain.ModerationStatus
		IsDelete, ContainsRealPerson                         bool
		application.ArtifactContent                          `gorm:"embedded"`
		ResolvedLocation                                     objectLocationRow `gorm:"embedded;embeddedPrefix:resolved_"`
	}
	// The JSON projection keeps established archives from before stable object
	// locations readable. A present binding must still prove its exact key.
	columns := `asset.id,asset.kind,asset.revision,asset.status,asset.moderation_status,asset.is_delete,asset.contains_real_person,
		asset.consent_record_id,asset.source_operation_id,asset.object_key,asset.byte_size AS size_bytes,asset.mime_type,asset.sha256,
		(to_jsonb(asset)->>'object_location_id')::uuid AS object_location_id`
	query := tx.Table("media.media_asset AS asset").
		Where("asset.project_id=? AND asset.id IN ?", projectID, ids).Order("asset.id")
	inlineLocation := requestID != uuid.Nil && !lock
	if requestID != uuid.Nil {
		query = query.Where("asset.source_ai_request_id=?", requestID)
	}
	if inlineLocation {
		// Formal gateway outputs always bind a location. Read both rows in one
		// statement when the caller's transaction uses READ COMMITTED.
		query = query.Joins("JOIN media.object_location location ON location.id=asset.object_location_id")
		columns += `,location.id AS resolved_id,location.profile_id AS resolved_profile_id,location.bucket AS resolved_bucket,
			location.object_key AS resolved_object_key,location.state AS resolved_state,location.byte_size AS resolved_byte_size,
			location.sha256 AS resolved_sha256,location.mime_type AS resolved_mime_type`
	}
	if lock {
		query = query.Clauses(clause.Locking{Strength: "SHARE"})
	}
	if err := query.Select(columns).Find(&assets).Error; err != nil {
		return nil, fmt.Errorf("read delivery assets: %w", err)
	}
	var locationIDs []uuid.UUID
	locations := make(map[uuid.UUID]*domain.ObjectLocation, len(assets))
	for _, asset := range assets {
		if inlineLocation {
			location := asset.ResolvedLocation.domain()
			locations[location.ID] = &location
		} else if asset.ObjectLocationID != nil {
			locationIDs = append(locationIDs, *asset.ObjectLocationID)
		}
	}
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
		var location *domain.ObjectLocation
		if asset.ObjectLocationID != nil {
			location = locations[*asset.ObjectLocationID]
		}
		available := !asset.IsDelete && asset.Status == domain.StatusReady &&
			(asset.ObjectLocationID == nil || location.Readable(asset.ObjectKey))
		approved := asset.ModerationStatus == domain.ModerationPassed
		facts[asset.ID] = application.DeliveryAsset{
			SourceOperationID: asset.SourceOperationID,
			Location:          location,
			Content:           asset.ArtifactContent,
			Kind:              asset.Kind,
			Revision:          asset.Revision,
			Ready:             available && approved,
			Reusable:          available && (approved || asset.ModerationStatus == domain.ModerationSkipped) && !asset.ContainsRealPerson && asset.ConsentRecordID == nil,
		}
	}
	return facts, nil
}
