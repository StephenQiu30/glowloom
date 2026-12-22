package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

// NewProviderLogoStore reuses routed image writes with platform-only upload authority.
func NewProviderLogoStore(db *gorm.DB, actors AvatarActorAccessFactory, cleanup StorageCleanupFactory) *AvatarStore {
	s := NewAvatarStore(db, actors, cleanup)
	s.providerLogo = true
	return s
}

func uploadEventAction(logo bool) string {
	if logo {
		return "provider_logo.uploaded"
	}
	return "avatar.uploaded"
}

// ProviderLogoTransaction permits owner previews and authenticated reads of bound logos.
// It rechecks live sessions, purpose and bindings on both sides of URL signing.
func (s *AvatarStore) ProviderLogoTransaction(ctx context.Context, actor application.Actor, id uuid.UUID, clock func() time.Time, run func(domain.MediaAsset) error) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := NewAvatarStore(tx, s.actors, s.cleanupRoutes).authorize(ctx, tx, actor, clock); err != nil {
			return err
		}
		var row assetRow
		err := tx.Model(&assetRow{}).Clauses(clause.Locking{Strength: "SHARE"}).
			Where("id=? AND project_id IS NULL AND NOT is_delete AND kind='image' AND origin='upload' AND status='ready' AND moderation_status='passed' AND mime_type='image/png' AND codec='png'", id).
			Where("byte_size BETWEEN 1 AND ? AND width BETWEEN 1 AND ? AND height BETWEEN 1 AND ? AND duration_ms IS NULL", application.AvatarOutputMaxBytes, application.AvatarOutputMaxDimension, application.AvatarOutputMaxDimension).
			Where("moderation_detail->'provider_logo'->>'method'='server_reencode_png' AND moderation_detail->'provider_logo'->>'version'='1'").
			Where("(personal_actor_id=? OR id IN (SELECT logo_asset_id FROM catalog.provider WHERE logo_asset_id IS NOT NULL AND NOT is_delete))", actor.ID).Take(&row).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return application.ErrNotFound
		}
		if err != nil {
			return err
		}
		if err := row.loadLocation(tx); err != nil {
			return err
		}
		asset := row.domain()
		if asset.Validate() != nil {
			return application.ErrNotFound
		}
		return run(asset)
	})
}

// ReadBoundProviderLogos batch-loads normalized provider logo locations for bound asset IDs.
// Missing or ineligible assets are omitted from the returned map.
func (s *AvatarAccess) ReadBoundProviderLogos(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]domain.ObjectRef, error) {
	if len(ids) == 0 {
		return map[uuid.UUID]domain.ObjectRef{}, nil
	}
	tx := s.db.WithContext(ctx)
	var rows []assetRow
	err := tx.Model(&assetRow{}).
		Where("id IN ? AND project_id IS NULL AND NOT is_delete AND kind = ? AND origin = ? AND status = ? AND moderation_status = ? AND mime_type = ? AND codec = ?",
			ids, string(domain.KindImage), string(domain.OriginUpload), string(domain.StatusReady), string(domain.ModerationPassed), "image/png", "png").
		Where("byte_size BETWEEN 1 AND ? AND width BETWEEN 1 AND ? AND height BETWEEN 1 AND ? AND duration_ms IS NULL",
			application.AvatarOutputMaxBytes, application.AvatarOutputMaxDimension, application.AvatarOutputMaxDimension).
		Where("moderation_detail->'provider_logo'->>'method' = ? AND moderation_detail->'provider_logo'->>'version' = ?", "server_reencode_png", "1").
		Find(&rows).Error
	if err != nil {
		return nil, err
	}
	return readBatchObjectRefs(tx, rows)
}
