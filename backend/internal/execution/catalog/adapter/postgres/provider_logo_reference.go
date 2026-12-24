package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// ProviderLogoReferences retains bound display assets independently of execution.
type ProviderLogoReferences struct{ db *gorm.DB }

// NewProviderLogoReferences injects the caller's media transaction.
func NewProviderLogoReferences(db *gorm.DB) *ProviderLogoReferences {
	return &ProviderLogoReferences{db: db}
}

// HasRetainedMediaReference retains display assets while a live provider binds them.
func (s *ProviderLogoReferences) HasRetainedMediaReference(ctx context.Context, id uuid.UUID) (bool, error) {
	var exists int
	result := s.db.WithContext(ctx).
		Table("catalog.provider").
		Select("1").
		Where("logo_asset_id = ? AND NOT is_delete", id).
		Limit(1).
		Scan(&exists)
	return result.RowsAffected > 0, result.Error
}
