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

type providerInputRow struct {
	Revision   int64
	Kind       domain.Kind
	SHA256     string
	ByteSize   int64
	DurationMS *int64
	Width      *int32
	Height     *int32
	LocationID uuid.UUID
	ProfileID  string
	Bucket     string
	Key        string
}

// LockProviderInputAsset proves that the asset and its accepted physical
// original still have the same bytes. A caller omits projectID only after
// authorizing an exact subject binding. Both locks live in its transaction.
func (s *Store) LockProviderInputAsset(ctx context.Context, id uuid.UUID, projectID *uuid.UUID) (application.ProviderInputAsset, error) {
	if s == nil || !hasMediaTransaction(s.db) {
		return application.ProviderInputAsset{}, application.ErrUnavailable
	}
	query := s.db.WithContext(ctx).
		Table("media.media_asset AS a").
		Select(`a.revision, a.kind, a.sha256, a.byte_size, a.duration_ms, a.width, a.height,
			l.id AS location_id, l.profile_id, l.bucket, l.object_key AS key`).
		Joins("JOIN media.object_location AS l ON l.id = a.object_location_id").
		Where("a.id = ? AND NOT a.is_delete AND a.status = ? AND a.moderation_status IN ? AND NOT a.contains_real_person",
			id, domain.StatusReady, []domain.ModerationStatus{domain.ModerationPassed, domain.ModerationSkipped}).
		Where("l.state = ? AND l.object_key = a.object_key AND l.sha256 = a.sha256 AND l.byte_size = a.byte_size",
			domain.ObjectLocationAccepted)
	if projectID != nil {
		query = query.Where("a.project_id = ?", *projectID)
	}
	var row providerInputRow
	if err := query.Clauses(clause.Locking{Strength: "SHARE"}).Take(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return application.ProviderInputAsset{}, application.ErrNotFound
		}
		return application.ProviderInputAsset{}, fmt.Errorf("lock provider input original: %w", err)
	}
	return application.ProviderInputAsset{
		LocationID: row.LocationID,
		Object: domain.ObjectRef{
			ProfileID: row.ProfileID,
			Bucket:    row.Bucket,
			Key:       row.Key,
		},
		Kind:       row.Kind,
		Revision:   row.Revision,
		SHA256:     row.SHA256,
		ByteSize:   row.ByteSize,
		DurationMS: row.DurationMS,
		Width:      row.Width,
		Height:     row.Height,
	}, nil
}
