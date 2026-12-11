package application

import (
	"context"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/media/contract"
)

// CanvasPurgePlan records the fence state of a Media asset scheduled for removal.
type CanvasPurgePlan struct {
	Purge  canvas.AssetPurge
	State  canvas.AssetPurgeState
	Cancel bool
}

// PurgeCanvasBoundary changes the asset fence in the Canvas service.
type PurgeCanvasBoundary interface {
	PrepareAssetPurge(context.Context, canvas.AssetPurge) (canvas.AssetPurgeState, error)
	CancelAssetPurge(context.Context, canvas.AssetPurge) (canvas.AssetPurgeState, error)
	CompleteAssetPurge(context.Context, canvas.AssetPurge) (canvas.AssetPurgeState, error)
}

// PurgeCanvasSource reads and records the Canvas fence against a Media purge lease.
type PurgeCanvasSource interface {
	PlanCanvasPurge(context.Context, PurgeLease, int) (*CanvasPurgePlan, error)
	ConfirmCanvasPurge(context.Context, PurgeLease, int, CanvasPurgePlan, canvas.AssetPurgeState) error
}

type purgeCanvasWork struct {
	source PurgeCanvasSource
	owner  PurgeCanvasBoundary
}

// WithCanvasFence binds Media removal to the Canvas fence and its durable receipt.
func (w *PurgeWorker) WithCanvasFence(source PurgeCanvasSource, owner PurgeCanvasBoundary) *PurgeWorker {
	w.canvas = &purgeCanvasWork{source: source, owner: owner}
	return w
}

func (w *PurgeWorker) startItem(ctx context.Context, lease PurgeLease, index int) (bool, *CanvasPurgePlan, error) {
	var plan *CanvasPurgePlan
	if w.canvas != nil {
		var err error
		plan, err = w.canvas.source.PlanCanvasPurge(ctx, lease, index)
		if err != nil {
			return false, nil, err
		}
		if plan != nil && plan.Cancel && plan.State != canvas.AssetPurgeCancelled {
			state, err := w.canvas.owner.CancelAssetPurge(ctx, plan.Purge)
			if err != nil {
				return false, nil, err
			}
			if state != canvas.AssetPurgeCancelled {
				return false, nil, ErrUnavailable
			}
			if err := w.canvas.source.ConfirmCanvasPurge(ctx, lease, index, *plan, state); err != nil {
				return false, nil, err
			}
		}
	}
	done, err := w.repo.StartPurgeItem(ctx, lease, index)
	if err != nil || done || plan == nil || plan.State == canvas.AssetPurgePrepared || plan.State == canvas.AssetPurgeCompleted {
		return done, plan, err
	}
	state, err := w.canvas.owner.PrepareAssetPurge(ctx, plan.Purge)
	if err != nil {
		return false, nil, err
	}
	if state != canvas.AssetPurgePrepared && state != canvas.AssetPurgeCompleted {
		return false, nil, ErrUnavailable
	}
	if err := w.canvas.source.ConfirmCanvasPurge(ctx, lease, index, *plan, state); err != nil {
		return false, nil, err
	}
	plan.State = state
	return false, plan, nil
}

func (w *PurgeWorker) finishCanvasItem(ctx context.Context, lease PurgeLease, index int, plan *CanvasPurgePlan) error {
	if plan == nil || plan.State == canvas.AssetPurgeCompleted {
		return nil
	}
	state, err := w.canvas.owner.CompleteAssetPurge(ctx, plan.Purge)
	if err != nil {
		return err
	}
	if state != canvas.AssetPurgeCompleted {
		return ErrUnavailable
	}
	return w.canvas.source.ConfirmCanvasPurge(ctx, lease, index, *plan, state)
}
