package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

// LockProviderInputAsset proves that the asset and its accepted physical
// original still have the same bytes. A caller omits projectID only after
// authorizing an exact subject binding. Both locks live in its transaction.
func (s *Store) LockProviderInputAsset(ctx context.Context, id uuid.UUID, projectID *uuid.UUID) (application.ProviderInputAsset, error) {
	if s == nil || !hasMediaTransaction(s.db) {
		return application.ProviderInputAsset{}, application.ErrUnavailable
	}
	var asset application.ProviderInputAsset
	row := s.db.WithContext(ctx).Raw(`SELECT a.revision,a.kind,a.sha256,a.byte_size,a.duration_ms,a.width,a.height,
		l.id AS location_id,l.profile_id,l.bucket,l.object_key AS key
		FROM media.media_asset a JOIN media.object_location l ON l.id=a.object_location_id
		WHERE a.id=? AND NOT a.is_delete AND a.status=? AND a.moderation_status IN ? AND NOT a.contains_real_person
		AND (?::uuid IS NULL OR a.project_id=?)
		AND l.state=? AND l.object_key=a.object_key AND l.sha256=a.sha256 AND l.byte_size=a.byte_size
		FOR SHARE OF a,l`, id, domain.StatusReady, []domain.ModerationStatus{domain.ModerationPassed, domain.ModerationSkipped}, projectID, projectID, domain.ObjectLocationAccepted).Row()
	err := row.Scan(&asset.Revision, &asset.Kind, &asset.SHA256, &asset.ByteSize, &asset.DurationMS, &asset.Width, &asset.Height,
		&asset.LocationID, &asset.Object.ProfileID, &asset.Object.Bucket, &asset.Object.Key)
	if errors.Is(err, sql.ErrNoRows) {
		return application.ProviderInputAsset{}, application.ErrNotFound
	}
	if err != nil {
		return application.ProviderInputAsset{}, fmt.Errorf("lock provider input original: %w", err)
	}
	return asset, nil
}
