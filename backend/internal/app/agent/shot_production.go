package agent

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	agentpg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

// Only an explicit selection limits production. Ordinary @ references remain context.
func runShotSelection(ctx context.Context, tx *gorm.DB, scope domain.Scope, run uuid.UUID) (*app.ShotProduction, error) {
	raw, err := agentpg.ReadRunShotProduction(ctx, tx, run)
	if err != nil {
		return nil, err
	}
	return app.ReadShotProduction(raw, scope)
}

// The canvas owns live content. A name alone never qualifies a generic text node as a shot.
func selectedShots(ctx context.Context, store productionCanvas, scope domain.Scope, pin *app.ShotProduction) ([]string, error) {
	state, err := store.LoadYjs(ctx, app.Principal(scope), pin.CanvasID)
	if err != nil {
		return nil, businessError(err)
	}
	if state.Document.ProjectID != scope.ProjectID || !state.Document.Permissions.Write {
		return nil, domain.ErrNotFound
	}
	if state.CommandDocument.Revision != pin.Revision || int64(state.CommitSeq) != pin.CommitSeq {
		return nil, domain.ErrConflict
	}
	found, err := readDraftShots(store.tx.WithContext(ctx), pin.CanvasID, pin.NodeIDs)
	if err != nil {
		return nil, err
	}
	byID := make(map[uuid.UUID]string, len(pin.NodeIDs))
	for _, node := range state.CommandDocument.Nodes {
		if found[node.ID] && node.NodeType == graph.NodeTypeText && strings.TrimSpace(selectedNodeText(node)) != "" {
			byID[node.ID] = node.Title
		}
	}
	titles := make([]string, len(pin.NodeIDs))
	for i, id := range pin.NodeIDs {
		if strings.TrimSpace(byID[id]) == "" {
			return nil, domain.ErrNotFound
		}
		titles[i] = byID[id]
	}
	return titles, nil
}

func (b *Boundary) checkShotQuote(ctx context.Context, tx *gorm.DB, scope domain.Scope, run uuid.UUID, inputs []quoteInput) error {
	pin, err := runShotSelection(ctx, tx, scope, run)
	if err != nil || pin == nil {
		return err
	}
	if len(inputs) != len(pin.NodeIDs) {
		return domain.ErrBlocked
	}
	for i, in := range inputs {
		src := in.Source
		if src == nil || !src.Valid() || src.CanvasID != pin.CanvasID || src.NodeID != pin.NodeIDs[i] || src.Revision != pin.Revision || src.ShotID != nil || src.RowID != nil ||
			in.Capability != "video.generate" || in.OutputCount != 1 || in.Mode != "text2video" || len(in.MediaInputs) != 0 || in.hasResultReference() {
			return domain.ErrBlocked
		}
	}
	_, err = selectedShots(ctx, b.production(tx), scope, pin)
	return err
}

// Re-read immutable admission and live ownership on proposal, approval and confirmation.
// A paid decision cannot be widened, presented as one item or rebound after an edit.
func (v proposalValidator) bindShotSelection(ctx context.Context, s domain.Scope, run uuid.UUID, items []batchItem) error {
	pin, err := runShotSelection(ctx, v.tx, s, run)
	if err != nil || pin == nil {
		return err
	}
	if len(items) != len(pin.NodeIDs) {
		return domain.ErrBlocked
	}
	titles, err := selectedShots(ctx, productionCanvas{tx: v.tx, bindings: v.canvas}, s, pin)
	if err != nil {
		return err
	}
	for i, id := range pin.NodeIDs {
		item := &items[i]
		if item.CanvasID == nil || *item.CanvasID != pin.CanvasID || item.NodeID == nil || *item.NodeID != id || item.CanvasRevision != pin.Revision || item.Mode != "text2video" {
			return domain.ErrConflict
		}
		shot := draftShotID(id)
		item.DraftShotID = &shot
		item.DraftShotTitle = titles[i]
	}
	return nil
}
