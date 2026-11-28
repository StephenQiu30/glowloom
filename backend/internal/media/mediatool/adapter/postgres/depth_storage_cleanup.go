package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"

	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/domain"
)

// DepthBlocksStorageRemoval checks whether a location still has a live depth
// owner. Media already holds the work and location locks in this transaction.
// The depth worker acquires the job lock before the object lock, so this check
// reads its durable state without taking another job lock.
func DepthBlocksStorageRemoval(tx *gorm.DB, locationID uuid.UUID, work media.StorageWorkOwner) (bool, error) {
	var count int64
	if err := tx.Model(&depthObjectRecord{}).
		Where("object_location_id = ? AND status <> ?", locationID, application.DepthObjectStatusRemoved).
		Count(&count).Error; err != nil || count == 0 {
		return false, err
	}
	if work.Kind != media.StorageWorkKindDepth {
		return true, nil
	}

	var references []struct {
		JobID, ProjectID                            uuid.UUID
		Attempt                                     int
		ProcessState                                domain.DepthProcessState
		ExecutionUnconfirmed, CancellationRequested bool
		Status                                      domain.DepthStatus
	}
	err := tx.Table("mediatool.depth_object AS o").
		Select("o.job_id, o.attempt, j.project_id, j.process_state, j.execution_unconfirmed, j.cancellation_requested, j.status").
		Joins("JOIN mediatool.depth_job AS j ON j.id = o.job_id AND j.attempt = o.attempt").
		Where("o.object_location_id = ?", locationID).
		Find(&references).Error
	if err != nil {
		return false, err
	}
	if len(references) == 0 {
		return true, nil
	}
	for _, ref := range references {
		stopped := ref.ProcessState == domain.DepthProcessEnded || ref.ProcessState == domain.DepthProcessNone
		published := ref.Status == domain.DepthSucceeded || ref.Status == domain.DepthReviewRequired
		if application.StorageOwner(media.StorageWorkKindDepth, ref.ProjectID, ref.JobID, ref.Attempt) != work ||
			published || !ref.CancellationRequested || ref.ExecutionUnconfirmed || !stopped {
			return true, nil
		}
	}
	return false, nil
}
