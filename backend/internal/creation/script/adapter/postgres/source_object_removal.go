package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

// CheckPrivateSourceRemoval allows only references owned by the same pending
// publication with a cancellation request. The caller holds the object location lock.
func CheckPrivateSourceRemoval(tx *gorm.DB, locationID, intentID, projectID uuid.UUID, fromObjectState bool) (bool, error) {
	query := tx.Table("script.object_intent AS i").
		Joins("JOIN script.command AS c ON c.actor_id = i.actor_id AND c.request_id = i.request_id").
		Joins("JOIN script.command_state AS s ON s.actor_id = c.actor_id AND s.request_id = c.request_id").
		Where("i.object_location_id = ? AND NOT (COALESCE(c.plan->>'storage_intent_id', '') = ? AND c.project_id = ? AND s.status = ? AND s.cancellation_requested)",
			locationID, intentID.String(), projectID, domain.CommandStatusPending)
	if fromObjectState {
		query = query.Joins("JOIN script.object_state AS o ON o.object_key = i.object_key AND o.object_location_id = i.object_location_id")
	}
	var count int64
	err := query.Count(&count).Error
	return count == 0, err
}
