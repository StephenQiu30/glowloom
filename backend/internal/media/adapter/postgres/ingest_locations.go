package postgres

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

func acceptIngestLocations(tx *gorm.DB, asset domain.MediaAsset, rends []domain.Rendition) error {
	if asset.SourceOperationID == nil {
		return application.ErrStorageIdentityConflict
	}
	return acceptWorkLocations(tx, asset, rends, *asset.SourceOperationID)
}

func acceptWorkLocations(tx *gorm.DB, asset domain.MediaAsset, rends []domain.Rendition, workID uuid.UUID) error {
	if asset.ObjectLocation == nil {
		for _, r := range rends {
			if r.ObjectLocation != nil {
				return application.ErrStorageIdentityConflict
			}
		}
		return nil
	}
	owner := application.StorageWorkOwner{Kind: application.StorageWorkKindOperation, OwnerID: asset.ProjectID, WorkID: workID}
	intent, found, err := readStorageWork(tx, owner)
	if err != nil {
		return err
	}
	if !found || intent.State != application.StorageWorkOpen {
		return application.ErrStorageRouteConflict
	}
	locations := []*domain.ObjectLocation{asset.ObjectLocation}
	keys := []string{asset.ObjectKey}
	sizes := []int64{asset.ByteSize}
	for _, r := range rends {
		if r.ObjectLocation == nil || r.ByteSize == nil {
			return application.ErrStorageIdentityConflict
		}
		locations = append(locations, r.ObjectLocation)
		keys = append(keys, r.ObjectKey)
		sizes = append(sizes, *r.ByteSize)
	}
	seen := map[uuid.UUID]bool{}
	for i, loc := range locations {
		if loc.ID == uuid.Nil || seen[loc.ID] || loc.Ref != (domain.ObjectRef{ProfileID: intent.ProfileID, Bucket: intent.Bucket, Key: keys[i]}) || loc.ByteSize == nil || *loc.ByteSize != sizes[i] || loc.MIMEType == nil || *loc.MIMEType == "" || loc.SHA256 == nil || len(*loc.SHA256) != 64 {
			return application.ErrStorageIdentityConflict
		}
		if i == 0 && (*loc.MIMEType != asset.MimeType || asset.SHA256 == nil || *loc.SHA256 != *asset.SHA256) {
			return application.ErrObjectMismatch
		}
		seen[loc.ID] = true
		var row objectLocationRow
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", loc.ID).Take(&row).Error
		actual := row.domain()
		if err != nil {
			return err
		}
		if row.ID == uuid.Nil || row.OwnerIntentID == nil || *row.OwnerIntentID != intent.ID || row.OwnerSessionID != nil || actual.Ref != loc.Ref || (actual.State != domain.ObjectLocationPresent && actual.State != domain.ObjectLocationAccepted) || actual.ByteSize == nil || *actual.ByteSize != *loc.ByteSize || actual.MIMEType == nil || *actual.MIMEType != *loc.MIMEType || actual.SHA256 == nil || *actual.SHA256 != *loc.SHA256 {
			return application.ErrStorageIdentityConflict
		}
		updated := tx.Model(&objectLocationRow{}).Where("id = ? AND owner_intent_id = ? AND state IN ?", loc.ID, intent.ID, []domain.ObjectLocationState{domain.ObjectLocationPresent, domain.ObjectLocationAccepted}).Update("state", domain.ObjectLocationAccepted)
		if updated.Error != nil {
			return updated.Error
		}
		if updated.RowsAffected != 1 {
			return application.ErrStorageRouteConflict
		}
	}
	return nil
}

func insertIngestMedia(tx *gorm.DB, a domain.MediaAsset, rends []domain.Rendition) error {
	row := map[string]any{"id": a.ID, "project_id": a.ProjectID, "kind": string(a.Kind), "origin": string(domain.OriginGenerated), "status": string(domain.StatusProcessing), "object_key": a.ObjectKey, "file_name": "", "mime_type": a.MimeType, "byte_size": a.ByteSize, "sha256": a.SHA256, "width": a.Width, "height": a.Height, "duration_ms": a.DurationMS, "fps": a.FPS, "audio_channels": a.AudioChannels, "codec": a.Codec, "source_operation_id": a.SourceOperationID, "provider_key": a.ProviderKey, "model_key": a.ModelKey, "region": a.Region, "moderation_status": string(domain.ModerationPending), "aigc_marked": a.AIGCMarked, "contains_real_person": a.ContainsRealPerson, "revision": 1, "create_time": a.CreateTime, "update_time": a.UpdateTime}
	if a.ObjectLocation != nil {
		row["object_location_id"] = a.ObjectLocation.ID
	}
	q := tx.Table("media.media_asset").Create(row)
	if q.Error != nil {
		return fmt.Errorf("insert generated media: %w", q.Error)
	}
	if q.RowsAffected != 1 {
		return ErrOutputConflict
	}
	for _, r := range rends {
		row := map[string]any{"id": r.ID, "media_asset_id": a.ID, "kind": string(r.Kind), "object_key": r.ObjectKey, "width": r.Width, "height": r.Height, "byte_size": r.ByteSize, "create_time": r.CreateTime, "update_time": r.UpdateTime}
		if r.ObjectLocation != nil {
			row["object_location_id"] = r.ObjectLocation.ID
		}
		q := tx.Table("media.rendition").Create(row)
		if q.Error != nil {
			return fmt.Errorf("insert generated rendition: %w", q.Error)
		}
		if q.RowsAffected != 1 {
			return ErrOutputConflict
		}
	}
	return nil
}

// CompleteGeneratedWork accepts storage only after the ordered original set
// matches the verified receipt and all of its renditions are accepted.
func (r *IngestRepository) CompleteGeneratedWork(ctx context.Context, operationID uuid.UUID, expected []application.ArtifactContent) error {
	if r == nil || r.db == nil || operationID == uuid.Nil || len(expected) < 1 || len(expected) > 8 {
		return application.ErrInvalidIngest
	}
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		project, err := r.authorizeOperation(tx, operationID, true)
		if err != nil {
			return err
		}
		projectID, canIngest, err := r.lockIngestSource(tx, operationID, uuid.Nil, project)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrOperationNotIngesting
		}
		if err != nil {
			return err
		}
		if !canIngest {
			return ErrOperationNotIngesting
		}
		intent, found, err := readStorageWork(tx, application.StorageWorkOwner{Kind: application.StorageWorkKindOperation, OwnerID: projectID, WorkID: operationID})
		if err != nil {
			return err
		}
		if !found {
			return application.ErrStorageRouteConflict
		}
		var outputs []struct {
			MediaAssetID                uuid.UUID
			Kind                        domain.Kind
			Sequence                    int
			Accepted                    bool
			application.ArtifactContent `gorm:"embedded"`
		}
		if err := tx.Table("(?) AS o", r.operations.MediaOutputs(tx)).
			Select(`a.id AS media_asset_id,a.kind,o.seq_no AS sequence,a.byte_size AS size_bytes,a.mime_type,a.sha256,
				COALESCE(o.project_id=? AND a.project_id=o.project_id AND a.source_operation_id=o.operation_id
				AND o.moderation_status=? AND a.status=? AND a.moderation_status=?
				AND l.owner_intent_id=? AND l.state=? AND l.byte_size=a.byte_size AND l.mime_type=a.mime_type AND l.sha256=a.sha256,false) AS accepted`,
				projectID, domain.ModerationPassed, domain.StatusReady, domain.ModerationPassed, intent.ID, domain.ObjectLocationAccepted).
			Joins("JOIN media.media_asset AS a ON a.id = o.media_asset_id").
			Joins("LEFT JOIN media.object_location AS l ON l.id = a.object_location_id AND l.object_key = a.object_key").
			Where("o.operation_id = ? AND NOT a.is_delete", operationID).
			Order("o.seq_no").Find(&outputs).Error; err != nil {
			return err
		}
		if len(outputs) != len(expected) {
			return application.ErrStorageRouteConflict
		}
		for index, output := range outputs {
			if !output.Accepted || output.Sequence != index+1 {
				return application.ErrStorageRouteConflict
			}
			if output.ArtifactContent != expected[index] || output.Kind != expected[index].Kind() {
				return application.ErrObjectMismatch
			}
			rends, err := findGeneratedRenditions(tx, output.MediaAssetID)
			if err != nil {
				return err
			}
			if !application.CompleteOutputRenditions(output.Kind, rends) {
				return application.ErrStorageRouteConflict
			}
			for _, rendition := range rends {
				loc := rendition.ObjectLocation
				if loc == nil || loc.State != domain.ObjectLocationAccepted || loc.Ref.ProfileID != intent.ProfileID || loc.Ref.Bucket != intent.Bucket {
					return application.ErrStorageIdentityConflict
				}
			}
		}
		var ids []uuid.UUID
		if err := tx.Model(&objectLocationRow{}).Where("owner_intent_id = ?", intent.ID).Order("id").Limit(15001).Pluck("id", &ids).Error; err != nil {
			return err
		}
		return NewStorageRoutes(tx).AcceptStorageWork(ctx, intent.ID, ids)
	})
}
