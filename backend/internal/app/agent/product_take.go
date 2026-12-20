package agent

import (
	"context"
	"slices"

	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

func (b *Boundary) productScene(ctx context.Context, a domain.Authority) (domain.Scope, draftDelivery, error) {
	if a.Scope.CanvasID == nil {
		return domain.Scope{}, draftDelivery{}, domain.ErrNotFound
	}
	s, err := b.canvasTargetScope(ctx, b.db, a.Scope)
	if err != nil {
		return s, draftDelivery{}, err
	}
	original, err := b.sceneDelivery(ctx, a, *s.CanvasID, uuid.Nil)
	if err != nil {
		return s, draftDelivery{}, err
	}
	if original.BriefID == nil {
		return s, draftDelivery{}, domain.ErrNotFound
	}
	return s, original, nil
}

// AdoptProductTake pins a verified output to its approved product shot.
func (b *Boundary) AdoptProductTake(ctx context.Context, a domain.Authority, choice app.ProductTakeChoice) (app.SceneTimelineShot, error) {
	scope, original, err := b.productScene(ctx, a)
	if err != nil {
		return app.SceneTimelineShot{}, err
	}
	if !slices.ContainsFunc(original.Nodes, func(n draftNodeReceipt) bool { return n.NodeID == choice.NodeID }) {
		return app.SceneTimelineShot{}, domain.ErrNotFound
	}
	in := app.EpisodeTakeChoice{CommandID: original.CommandID, NodeID: choice.NodeID, ShotDigest: choice.ShotDigest, AssetID: choice.AssetID, Revision: choice.Revision, PreviousAssetID: choice.PreviousAssetID, PreviousRevision: choice.PreviousRevision}
	return b.adoptReviewedTake(ctx, scope, original, in)
}
