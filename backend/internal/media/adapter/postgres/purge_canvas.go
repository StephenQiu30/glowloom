package postgres

import (
	"context"

	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/media/contract"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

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
			var started bool
			if err := tx.Raw(`SELECT EXISTS(SELECT 1 FROM media.purge_object WHERE job_id=? AND item_index=? AND removal_started)`,
				row.ID, index).Scan(&started).Error; err != nil {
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
			var started bool
			if !row.CancellationRequested {
				return domain.ErrPurgeConflict
			}
			if err := tx.Raw(`SELECT EXISTS(SELECT 1 FROM media.purge_object WHERE job_id=? AND item_index=? AND removal_started)`,
				row.ID, index).Scan(&started).Error; err != nil {
				return err
			}
			if started {
				return domain.ErrPurgeConflict
			}
		case canvas.AssetPurgeCompleted:
			var unconfirmed bool
			if err := tx.Raw(`SELECT EXISTS(SELECT 1 FROM media.purge_object WHERE job_id=? AND item_index=? AND NOT removed)`,
				row.ID, index).Scan(&unconfirmed).Error; err != nil {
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
