package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// ReadLegacyProviderModel resolves the immutable model version used for a historical request.
func ReadLegacyProviderModel(tx *gorm.DB, versionID uuid.UUID) (string, error) {
	var model struct{ ProviderModelID string }
	err := tx.Table("catalog.model_profile_version").Select("provider_model_id").Where("id = ?", versionID).Take(&model).Error
	return model.ProviderModelID, err
}
