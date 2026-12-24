package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/media/contract"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

func hasPurgeObject(tx *gorm.DB, jobID uuid.UUID, index int, predicate string) (bool, error) {
	var marker int
	res := tx.Model(&purgeObjectRow{}).
		Select("1").
		Where("job_id = ? AND item_index = ?", jobID, index).
		Where(predicate).
		Limit(1).
		Scan(&marker)
	return res.RowsAffected > 0, res.Error
}

// PlanCanvasPurge reads the required Canvas fence from a Media purge item.
func (s *PurgeStore) PlanCanvasPurge(ctx context.Context, lease application.PurgeLease, index int) (*application.CanvasPurgePlan, error) {
	var plan *application.CanvasPurgePlan
	err := s.withLease(ctx, lease, false, func(tx *gorm.DB, row purgeJobRow, _ libraryRow, _ application.LibraryProjectFacts) error {
		item, frozen, err := readPurgeItem(tx, row.ID, index)
		if err != nil || !item.CanvasFenceRequired {
			return err
		}
		if frozen.Asset == nil {
			return application.ErrUnavailable
		}
		plan = &application.CanvasPurgePlan{Purge: canvas.AssetPurge{AssetID: frozen.Asset.ID, PurgeID: row.ID, Revision: frozen.Asset.Revision}}
		if item.CanvasFenceState != nil {
			plan.State = canvas.AssetPurgeState(*item.CanvasFenceState)
		}
		if row.CancellationRequested {
			started, err := hasPurgeObject(tx, row.ID, index, "removal_started")
			if err != nil {
				return err
			}
			plan.Cancel = !started
		}
		return nil
	})
	return plan, err
}

// ConfirmCanvasPurge persists the Canvas fence state for the original purge item.
func (s *PurgeStore) ConfirmCanvasPurge(ctx context.Context, lease application.PurgeLease, index int, plan application.CanvasPurgePlan, state canvas.AssetPurgeState) error {
	return s.withLease(ctx, lease, false, func(tx *gorm.DB, row purgeJobRow, _ libraryRow, _ application.LibraryProjectFacts) error {
		item, frozen, err := readPurgeItem(tx, row.ID, index)
		if err != nil {
			return err
		}
		if !item.CanvasFenceRequired || frozen.Asset == nil || row.ID != plan.Purge.PurgeID || frozen.Asset.ID != plan.Purge.AssetID || frozen.Asset.Revision != plan.Purge.Revision {
			return domain.ErrPurgeConflict
		}
		if item.CanvasFenceState != nil && *item.CanvasFenceState == string(state) {
			return nil
		}
		switch state {
		case canvas.AssetPurgePrepared:
			if item.CanvasFenceState != nil || row.CancellationRequested || item.Status != domain.PurgeItemStatusRunning {
				return domain.ErrPurgeConflict
			}
		case canvas.AssetPurgeCancelled:
			if !row.CancellationRequested {
				return domain.ErrPurgeConflict
			}
			started, err := hasPurgeObject(tx, row.ID, index, "removal_started")
			if err != nil {
				return err
			}
			if started {
				return domain.ErrPurgeConflict
			}
		case canvas.AssetPurgeCompleted:
			unconfirmed, err := hasPurgeObject(tx, row.ID, index, "NOT removed")
			if err != nil {
				return err
			}
			if unconfirmed || item.CanvasFenceState == nil || *item.CanvasFenceState != string(canvas.AssetPurgePrepared) {
				return domain.ErrPurgeConflict
			}
		default:
			return domain.ErrPurgeConflict
		}
		return updateOne(tx, "media.purge_item", map[string]any{"job_id": row.ID, "item_index": index},
			map[string]any{"canvas_fence_state": state}, domain.ErrPurgeConflict)
	})
}
