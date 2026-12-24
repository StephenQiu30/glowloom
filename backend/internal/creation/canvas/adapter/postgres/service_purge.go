package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	canvascontract "github.com/StephenQiu30/glowloom-server/backend/internal/media/contract"
)

type assetPurgeFenceRow struct {
	AssetID  uuid.UUID                      `gorm:"column:asset_id"`
	PurgeID  uuid.UUID                      `gorm:"column:purge_id"`
	Revision int64                          `gorm:"column:revision"`
	State    canvascontract.AssetPurgeState `gorm:"column:state"`
}

func (assetPurgeFenceRow) TableName() string { return "canvas.asset_purge_fence" }

// PrepareAssetPurge fences new references while Media removes the asset.
func (s *ServiceLifecycle) PrepareAssetPurge(ctx context.Context, purge canvascontract.AssetPurge) (canvascontract.AssetPurgeState, error) {
	return s.setAssetPurge(ctx, purge, canvascontract.AssetPurgePrepared)
}

// CancelAssetPurge clears the pending removal fence.
func (s *ServiceLifecycle) CancelAssetPurge(ctx context.Context, purge canvascontract.AssetPurge) (canvascontract.AssetPurgeState, error) {
	return s.setAssetPurge(ctx, purge, canvascontract.AssetPurgeCancelled)
}

// CompleteAssetPurge records permanent removal using the original purge identity.
func (s *ServiceLifecycle) CompleteAssetPurge(ctx context.Context, purge canvascontract.AssetPurge) (canvascontract.AssetPurgeState, error) {
	return s.setAssetPurge(ctx, purge, canvascontract.AssetPurgeCompleted)
}

func (s *ServiceLifecycle) setAssetPurge(ctx context.Context, purge canvascontract.AssetPurge, action canvascontract.AssetPurgeState) (canvascontract.AssetPurgeState, error) {
	if purge.AssetID == uuid.Nil || purge.PurgeID == uuid.Nil || purge.Revision < 1 {
		return "", application.ErrServiceConflict
	}
	var state canvascontract.AssetPurgeState
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockAssetReferences(tx, []uuid.UUID{purge.AssetID}, false); err != nil {
			return err
		}
		var record struct {
			State    canvascontract.AssetPurgeState
			Revision int64
		}
		read := tx.Table("canvas.asset_purge_fence").
			Select("state, revision").
			Where("asset_id = ? AND purge_id = ?", purge.AssetID, purge.PurgeID).
			Scan(&record)
		if read.Error != nil {
			return read.Error
		}
		state = record.State
		if read.RowsAffected == 1 {
			if record.Revision != purge.Revision {
				return application.ErrServiceConflict
			}
			if state == action || action == canvascontract.AssetPurgePrepared {
				return nil
			}
			if state != canvascontract.AssetPurgePrepared {
				return application.ErrServiceConflict
			}
			update := tx.Table("canvas.asset_purge_fence").
				Where("asset_id = ? AND purge_id = ?", purge.AssetID, purge.PurgeID).
				Update("state", action)
			if update.Error != nil {
				return update.Error
			}
			state = action
			return nil
		}
		if action == canvascontract.AssetPurgeCompleted {
			return application.ErrServiceConflict
		}
		if action == canvascontract.AssetPurgePrepared {
			if err := requireUnfencedAssets(tx, []uuid.UUID{purge.AssetID}); err != nil {
				return err
			}
			used, err := retainedAssetReference(tx, purge.AssetID)
			if err != nil {
				return err
			}
			if used {
				return canvascontract.ErrAssetPurgeInUse
			}
		}
		if err := tx.Create(&assetPurgeFenceRow{
			AssetID:  purge.AssetID,
			PurgeID:  purge.PurgeID,
			Revision: purge.Revision,
			State:    action,
		}).Error; err != nil {
			return err
		}
		state = action
		return nil
	})
	if err != nil {
		return "", lifecycleConflict(err)
	}
	return state, nil
}

// FenceAssetReferences must run before publishing any newly retained reference.
// It serializes with purge under the same transaction-scoped asset locks.
func FenceAssetReferences(tx *gorm.DB, assetIDs []uuid.UUID) error {
	if len(assetIDs) == 0 {
		return nil
	}
	if _, ok := tx.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return application.ErrServiceConflict
	}
	if err := lockAssetReferences(tx, assetIDs, true); err != nil {
		return err
	}
	return requireUnfencedAssets(tx, assetIDs)
}

func requireUnfencedAssets(tx *gorm.DB, assetIDs []uuid.UUID) error {
	var hit int
	r := tx.Table("canvas.asset_purge_fence").
		Select("1").
		Where("asset_id IN ? AND state IN ?", assetIDs, []string{"prepared", "purged"}).
		Limit(1).
		Scan(&hit)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected > 0 {
		return canvascontract.ErrAssetFenced
	}
	return nil
}

func retainedAssetReference(tx *gorm.DB, asset uuid.UUID) (bool, error) {
	if found, err := retainedGraphReference(tx, nil, asset); err != nil || found {
		return found, err
	}
	// Check snapshots as well as projected history. A frozen copy's asset map
	// can retain a target identity before its target graph is materialized.
	var budget struct{ Count, Bytes int64 }
	verBytes := tx.Session(&gorm.Session{NewDB: true}).Table("canvas.collab_version").
		Select("octet_length(document_json::text)::bigint AS bytes")
	snapBytes := tx.Session(&gorm.Session{NewDB: true}).Table("canvas.project_copy_snapshot").
		Select("octet_length(documents::text)::bigint + octet_length(asset_mapping::text)::bigint AS bytes")
	if err := tx.Table("(? UNION ALL ? LIMIT ?) AS retained", verBytes, snapBytes, maxMediaReferenceFacts+1).
		Select("count(*) AS count, coalesce(sum(bytes), 0) AS bytes").
		Scan(&budget).Error; err != nil {
		return false, err
	}
	if budget.Count > maxMediaReferenceFacts || budget.Bytes > maxMediaReferenceHistoryBytes {
		return false, fmt.Errorf("retained Canvas snapshots exceed the reference budget")
	}
	type snapshot struct {
		DocumentJSON []byte
		IsPosition   bool
		HasAnchor    bool
	}
	var versions []snapshot
	if err := tx.Table("canvas.collab_version AS v").
		Select(`v.document_json, jsonb_exists(v.document_json, 'position_base_revision') AS is_position,
 EXISTS(SELECT 1 FROM canvas.collab_version a WHERE a.document_id = v.document_id AND a.epoch = v.epoch AND a.revision = (v.document_json->>'position_base_revision')::bigint AND NOT jsonb_exists(a.document_json, 'position_base_revision')) AS has_anchor`).
		Limit(maxMediaReferenceFacts + 1).
		Scan(&versions).Error; err != nil {
		return false, err
	}
	for _, row := range versions {
		// The immutable full anchor is checked by this same scan. Include
		// any retained text versions and fail closed on a broken reference.
		if row.IsPosition {
			var patch positionVersion
			if !row.HasAnchor || decodeReferenceJSON(row.DocumentJSON, &patch) != nil || !patch.validChanges() {
				return false, domain.ErrInvalidCommand
			}
			for _, edit := range patch.Texts {
				if found, err := nodeMediaReference("", nil, edit.Config, asset); err != nil || found {
					return found, err
				}
			}
			continue
		}
		var doc domain.Document
		if err := decodeReferenceJSON(row.DocumentJSON, &doc); err != nil || doc.ID == uuid.Nil {
			return false, domain.ErrInvalidCommand
		}
		for _, node := range doc.Nodes {
			if found, err := nodeMediaReference(node.RefType, node.RefID, node.Config, asset); err != nil || found {
				return found, err
			}
		}
	}
	var copies []struct{ Documents, AssetMapping []byte }
	if err := tx.Table("canvas.project_copy_snapshot").
		Select("documents, asset_mapping").
		Limit(maxMediaReferenceFacts + 1).
		Scan(&copies).Error; err != nil {
		return false, err
	}
	if len(versions)+len(copies) > maxMediaReferenceFacts {
		return false, fmt.Errorf("retained Canvas snapshots exceed the reference budget")
	}
	for _, row := range copies {
		var documents []domain.Document
		var mapping map[uuid.UUID]uuid.UUID
		if decodeReferenceJSON(row.Documents, &documents) != nil || decodeReferenceJSON(row.AssetMapping, &mapping) != nil || documents == nil || mapping == nil {
			return false, domain.ErrInvalidCommand
		}
		for source, target := range mapping {
			if source == uuid.Nil || target == uuid.Nil {
				return false, domain.ErrInvalidCommand
			}
			if source == asset || target == asset {
				return true, nil
			}
		}
		ids, err := projectionRetainedMedia(documents...)
		if err != nil {
			return false, err
		}
		for _, id := range ids {
			if id == asset {
				return true, nil
			}
		}
	}
	return false, nil
}
