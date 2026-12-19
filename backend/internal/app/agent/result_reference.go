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
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

const resultReferenceTool = "operation_result_reference"

type resultSelection struct {
	Position    int        `json:"position"`
	SourceRunID *uuid.UUID `json:"source_run_id,omitempty"`
}

// Position is the creator's one-based position. Sequence is local to one task.
type imageReference struct {
	SourceRunID  uuid.UUID `json:"source_run_id"`
	Position     int       `json:"position"`
	OperationID  uuid.UUID `json:"operation_id"`
	OutputID     uuid.UUID `json:"output_id"`
	Sequence     int32     `json:"sequence"`
	MediaAssetID uuid.UUID `json:"media_asset_id"`
	Revision     int64     `json:"revision"`
}

type resultMatch struct {
	State     string          `json:"state"`
	Reference *imageReference `json:"reference,omitempty"`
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

// Re-read the same approval, task and asset under the quote transaction. A
// previously resolved reference alone neither authorizes nor buys generation.
func validateResultReference(ctx context.Context, tx *gorm.DB, scope domain.Scope, run uuid.UUID, input quoteInput) error {
	want := input.ResultReference
	if want == nil || input.Source != nil || input.OutputCount > 1 || len(input.MediaInputs) != 1 || input.MediaInputs[0].SubjectBindingID != nil ||
		input.MediaInputs[0].MediaAssetID != want.MediaAssetID || want.Revision < 1 {
		return domain.ErrInvalid
	}
	return verifyImageReference(ctx, tx, scope, run, *want)
}

func verifyImageReference(ctx context.Context, tx *gorm.DB, scope domain.Scope, run uuid.UUID, want imageReference) error {
	got, err := resolveImageReference(ctx, tx, scope, run, resultSelection{want.Position, &want.SourceRunID})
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
	ids := approvedOperations(group, bound)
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
	ref := originalImage(task, choice.Position, sequence)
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

// The approval determines order. Both the confirmation and request bindings
// must prove the exact same members, irrespective of database or receipt order.
func approvedOperations(group pgagent.ConfirmedGeneration, bound []uuid.UUID) []uuid.UUID {
	if len(bound) == 0 || len(bound) > domain.MaxProductionOperations {
		return nil
	}
	var proposal struct {
		OperationID uuid.UUID   `json:"operation_id"`
		BatchID     uuid.UUID   `json:"batch_id"`
		Items       []batchItem `json:"items"`
	}
	var receipt struct {
		confirmedBatchItem
		BatchID uuid.UUID            `json:"batch_id"`
		Items   []confirmedBatchItem `json:"items"`
		Count   int                  `json:"confirmed_count"`
	}
	if json.Unmarshal(group.Candidate, &proposal) != nil || json.Unmarshal(group.Confirmation, &receipt) != nil ||
		proposal.BatchID != receipt.BatchID {
		return nil
	}
	if proposal.BatchID == uuid.Nil {
		if len(bound) != 1 || bound[0] == uuid.Nil || bound[0] != proposal.OperationID ||
			receipt.OperationID != bound[0] || receipt.ReservationID != bound[0] || len(proposal.Items) != 0 || len(receipt.Items) != 0 {
			return nil
		}
		return bound
	}
	if len(proposal.Items) != len(bound) || receipt.Count != len(bound) || len(receipt.Items) != len(bound) {
		return nil
	}
	confirmed := make(map[uuid.UUID]bool, len(bound))
	for _, id := range bound {
		confirmed[id] = false
	}
	for _, item := range receipt.Items {
		ok, exists := confirmed[item.OperationID]
		if !exists || ok || item.OperationID == uuid.Nil || item.OperationID != item.ReservationID {
			return nil
		}
		confirmed[item.OperationID] = true
	}
	ids := make([]uuid.UUID, 0, len(bound))
	for _, item := range proposal.Items {
		if !confirmed[item.OperationID] {
			return nil
		}
		delete(confirmed, item.OperationID)
		ids = append(ids, item.OperationID)
	}
	return ids
}

// Use the original sequence, never the index in a filtered list.
func originalImage(task operation.TaskDetail, position, sequence int) *imageReference {
	if position < 1 || sequence < 0 || sequence >= int(task.OutputCount) {
		return nil
	}
	var ref *imageReference
	for _, output := range task.Outputs {
		if int(output.Sequence) != sequence {
			continue
		}
		if ref != nil || output.Kind != "image" || output.ModerationStatus != "passed" ||
			output.ID == uuid.Nil || output.MediaAssetID == nil || *output.MediaAssetID == uuid.Nil {
			return nil
		}
		ref = &imageReference{OperationID: task.ID, Position: position, Sequence: output.Sequence,
			OutputID: output.ID, MediaAssetID: *output.MediaAssetID}
	}
	return ref
}
