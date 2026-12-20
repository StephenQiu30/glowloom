package agent

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgagent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

const resultReferenceTool = "operation_result_reference"

type resultSelection struct {
	RequireUnique bool       `json:"require_unique,omitempty"`
	Position      int        `json:"position"`
	SourceRunID   *uuid.UUID `json:"source_run_id,omitempty"`
}

type resultMatch struct {
	State     string              `json:"state"`
	Reference *app.ImageReference `json:"reference,omitempty"`
}

func readResultReference(ctx context.Context, tx *gorm.DB, scope domain.Scope, in domain.CallInput) (domain.CallResult, error) {
	var choice resultSelection
	if err := decode(in.Input, &choice); err != nil {
		return domain.CallResult{}, err
	}
	match, err := resolveImageReference(ctx, tx, scope, in.Grant.RootRunID, choice)
	if err != nil {
		return domain.CallResult{}, err
	}
	raw, err := json.Marshal(match)
	return domain.CallResult{Status: domain.CallStatusCompleted, Result: raw}, err
}

func (input quoteInput) hasResultReference() bool {
	return input.ResultReference != nil || input.ResultReferences != nil
}

// Re-read every approved output in the quote transaction. The plural form
// only represents two explicit endpoints in the same ordered result set.
func bindResultReferences(ctx context.Context, tx *gorm.DB, scope domain.Scope, run uuid.UUID, input *quoteInput) error {
	if input.Source != nil || input.OutputCount > 1 {
		return domain.ErrInvalid
	}
	refs := input.ResultReferences
	if input.ResultReference != nil {
		if refs != nil {
			return domain.ErrInvalid
		}
		refs = []app.ImageReference{*input.ResultReference}
	} else if len(refs) != 2 || len(input.MediaInputs) != 2 || input.Capability != "video.generate" || input.Mode != "image2video" ||
		input.MediaInputs[0].Role != "first_frame" || input.MediaInputs[1].Role != "last_frame" ||
		refs[0].SourceRunID != refs[1].SourceRunID || refs[0].Position == refs[1].Position ||
		refs[0].OutputID == refs[1].OutputID || refs[0].MediaAssetID == refs[1].MediaAssetID {
		return domain.ErrInvalid
	}
	if len(input.MediaInputs) != len(refs) {
		return domain.ErrInvalid
	}
	for i, ref := range refs {
		item := &input.MediaInputs[i]
		if item.SubjectBindingID != nil || item.MediaAssetID != ref.MediaAssetID || ref.Revision < 1 {
			return domain.ErrInvalid
		}
		if err := verifyImageReference(ctx, tx, scope, run, ref); err != nil {
			return err
		}
		item.ExpectedRevision = ref.Revision
	}
	return nil
}

func verifyImageReference(ctx context.Context, tx *gorm.DB, scope domain.Scope, run uuid.UUID, want app.ImageReference) error {
	got, err := resolveImageReference(ctx, tx, scope, run, resultSelection{Position: want.Position, SourceRunID: &want.SourceRunID})
	if err != nil {
		return err
	}
	if got.Reference == nil || *got.Reference != want {
		return domain.ErrConflict
	}
	return nil
}

func resolveImageReference(ctx context.Context, tx *gorm.DB, scope domain.Scope, run uuid.UUID, choice resultSelection) (resultMatch, error) {
	blocked := resultMatch{State: "unavailable"}
	if choice.Position < 1 || choice.Position > domain.MaxProductionOperations || choice.SourceRunID != nil && *choice.SourceRunID == uuid.Nil {
		return blocked, domain.ErrInvalid
	}
	eligible := pggateway.AgentImageRuns(tx, scope.ActorID, scope.ScopeID, scope.ProjectID)
	groups, err := pgagent.ReadConfirmedGenerations(ctx, tx, run, choice.SourceRunID, eligible)
	if err != nil || len(groups) == 0 {
		return blocked, err
	}
	if len(groups) > 1 {
		return resultMatch{State: "ambiguous"}, nil
	}
	group := groups[0]
	bound, err := pggateway.AgentIntentRequests(ctx, tx, pgagent.ToolReceiptProjection(tx, group.RunID), group.RunID, domain.MaxProductionOperations+1)
	if err != nil {
		return blocked, err
	}
	ids := app.ApprovedOperationOrder(group.Candidate, group.Confirmation, bound)
	if len(ids) == 0 || len(ids) > 1 && choice.Position > len(ids) {
		return blocked, nil
	}
	// Read the frozen output counts in one query. Only the chosen operation
	// needs full delivery, moderation and asset checks.
	inputs, err := pggateway.ReadRunQuoteInputs(ctx, tx, scope.ScopeID, scope.ActorID, group.RunID, ids)
	if err != nil || len(inputs) != len(ids) {
		return blocked, err
	}
	for _, input := range inputs {
		if input.Capability != "image.generate" || input.OutputCount < 1 || len(ids) > 1 && input.OutputCount != 1 {
			return blocked, nil
		}
	}
	if choice.RequireUnique && (len(inputs) != 1 || inputs[0].OutputCount != 1) {
		return resultMatch{State: "ambiguous"}, nil
	}
	id, sequence := ids[0], choice.Position-1
	if len(ids) > 1 {
		id, sequence = ids[choice.Position-1], 0
	}
	task, err := gatewayTask(ctx, tx, app.Principal(scope), scope.ProjectID, id)
	if err != nil {
		return blocked, businessError(err)
	}
	if task.ID != id || task.ProjectID != scope.ProjectID || task.Capability != "image.generate" ||
		scope.CanvasID != nil && task.Source != nil && task.Source.CanvasID != *scope.CanvasID {
		return blocked, nil
	}
	ref := app.OriginalImage(task, choice.Position, sequence)
	if ref == nil {
		return blocked, nil
	}
	asset, err := pgmedia.NewStore(tx).LockProviderInputAsset(ctx, ref.MediaAssetID, &scope.ProjectID)
	if errors.Is(err, media.ErrNotFound) {
		return blocked, nil
	}
	if err != nil {
		return blocked, err
	}
	if asset.Kind != "image" || asset.Revision < 1 {
		return blocked, nil
	}
	ref.SourceRunID, ref.Revision = group.RunID, asset.Revision
	return resultMatch{State: "matched", Reference: ref}, nil
}
