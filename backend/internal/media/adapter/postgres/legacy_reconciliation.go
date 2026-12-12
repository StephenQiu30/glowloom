package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// HasLegacyOperationReceipts checks Media's own transfer and publication history.
func HasLegacyOperationReceipts(tx *gorm.DB, operationID uuid.UUID) (bool, error) {
	for _, table := range []string{"media.operation_output_receipt", "media.provider_artifact_receipt"} {
		var ids []uuid.UUID
		if err := tx.Table(table).Where("operation_id = ?", operationID).Limit(1).Pluck("operation_id", &ids).Error; err != nil {
			return false, err
		}
		if len(ids) > 0 {
			return true, nil
		}
	}
	return false, nil
}
