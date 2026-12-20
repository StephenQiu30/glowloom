package agent

import (
	"context"
	"encoding/json"
	"slices"

	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"

	"github.com/google/uuid"

	pgagent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	pgbible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/adapter/postgres"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

func makeTurnaround(t app.TurnaroundTarget, image app.TurnaroundImage) bible.Turnaround {
	return bible.Turnaround{EntryID: t.EntryID, VersionID: t.VersionID, ExpectedRevision: t.ExpectedRevision, LookID: t.LookID, AssetID: image.AssetID, AssetRevision: image.AssetRevision}
}

// BindCharacterImage is the existing-image path. It never creates a quote.
func (b *Boundary) BindCharacterImage(ctx context.Context, actor identity.Principal, project, entry uuid.UUID, in app.BindCharacterImage) (app.TurnaroundResult, error) {
	var out app.TurnaroundResult
	if b.definitions == nil {
		return out, domain.ErrUnavailable
	}
	out.Target = app.TurnaroundTarget{EntryID: entry, VersionID: in.VersionID, ExpectedRevision: in.ExpectedRevision, LookID: in.LookID}
	saved, err := b.definitions.AdoptTurnaround(ctx, biblewire.Actor(actor), project, makeTurnaround(out.Target, in.TurnaroundImage))
	if err != nil {
		return out, businessError(err)
	}
	out.Image = &in.TurnaroundImage
	out.ConfirmedVersionID = saved.ConfirmedVersionID
	out.Status = "adopted"
	return out, nil
}

func (b *Boundary) turnaroundCandidate(ctx context.Context, a domain.Authority, entry uuid.UUID) (app.TurnaroundResult, error) {
	var out app.TurnaroundResult
	pins, err := app.TurnaroundsFromSelection(a.ModelSelection)
	if err != nil || len(pins) == 0 {
		return out, domain.ErrNotFound
	}
	if entry == uuid.Nil {
		if len(pins) != 1 {
			return out, domain.ErrInvalid
		}
		entry = pins[0].EntryID
	}
	index := slices.IndexFunc(pins, func(t app.TurnaroundTarget) bool { return t.EntryID == entry })
	if index < 0 {
		return out, domain.ErrNotFound
	}
	out.Target = pins[index]
	approved, err := pgagent.TurnaroundApproval(ctx, b.db, a.RootRunID)
	if err != nil {
		return out, err
	}
	if approved.RunID == uuid.Nil {
		out.Status = "not_ordered"
		return out, nil
	}
	ops, err := pggateway.AgentIntentRequests(ctx, b.db, pgagent.ToolReceiptProjection(b.db, a.RootRunID), a.RootRunID, domain.MaxProductionOperations+1)
	if err != nil {
		return out, err
	}
	ids := app.ApprovedOperationOrder(approved.Candidate, approved.Confirmation, ops)
	if len(ids) != len(pins) {
		return out, domain.ErrConflict
	}
	op := ids[index]
	var batchID *uuid.UUID
	if len(pins) > 1 {
		var batch batchCandidate
		if json.Unmarshal(approved.Candidate, &batch) != nil || batch.BatchID == uuid.Nil || len(batch.Items) != len(pins) || batch.Items[index].Character == nil || domain.ContentHash(*batch.Items[index].Character) != domain.ContentHash(out.Target) {
			return out, domain.ErrConflict
		}
		// The public child projection can omit its group. Verify the gateway's
		// original order against both the authorized decision and the bound requests.
		raw, found, readErr := pggateway.ReadBatchQuote(ctx, b.db, batch.BatchID, a.Scope.ScopeID, a.Scope.ProjectID, a.Scope.ActorID)
		if readErr != nil {
			return out, readErr
		}
		var quoted []uuid.UUID
		if !found || json.Unmarshal(raw, &quoted) != nil || !slices.Equal(quoted, ids) {
			return out, domain.ErrConflict
		}
		batchID = &batch.BatchID
		out.CharacterTitle = batch.Items[index].CharacterTitle
	}
	s := a.Scope
	task, err := gatewayTask(ctx, b.db, app.Principal(s), s.ProjectID, op)
	if err != nil {
		return out, businessError(err)
	}
	if task.ID != op || task.ProjectID != s.ProjectID || task.Capability != "image.generate" || task.Mode != "text2image" || task.OutputCount != 1 || (task.BatchID != nil && (batchID == nil || *task.BatchID != *batchID)) || task.Source != nil {
		return out, domain.ErrConflict
	}
	out.OperationID = &op
	out.Status = string(task.Status)
	if task.Status != "completed" {
		return out, nil
	}
	if len(task.Outputs) != 1 {
		return out, domain.ErrConflict
	}
	file := task.Outputs[0]
	if file.ID == uuid.Nil || file.Kind != "image" || file.MediaAssetID == nil || file.ModerationStatus != "passed" {
		return out, domain.ErrBlocked
	}
	reader := pgmedia.NewScopedStore(b.db, mediawire.NewMediaWorkerScopeAccess)
	asset, err := reader.FindAsset(ctx, mediawire.Actor(app.Principal(s)), s.ProjectID, *file.MediaAssetID)
	if err != nil {
		return out, businessError(err)
	}
	if asset.Kind != mediadomain.KindImage || !asset.CanReference() || asset.SHA256 == nil {
		return out, domain.ErrBlocked
	}
	out.OutputID = &file.ID
	out.Image = &app.TurnaroundImage{AssetID: *file.MediaAssetID, AssetRevision: asset.Revision}
	out.Status = "candidate"
	return out, nil
}

// CharacterTurnaround reopens the confirmed operation. A delivery is only
// a candidate until the creator explicitly chooses its verified revision.
func (b *Boundary) CharacterTurnaround(ctx context.Context, actor identity.Principal, a domain.Authority, entry uuid.UUID, decision *app.TurnaroundImage) (app.TurnaroundResult, error) {
	if b.definitions == nil {
		return app.TurnaroundResult{}, domain.ErrUnavailable
	}
	if a.Scope.ActorID != actor.ID || a.Scope.OrgID != actor.OrgID || a.Scope.ScopeID != actor.ScopeID {
		return app.TurnaroundResult{}, domain.ErrNotFound
	}
	out, err := b.turnaroundCandidate(ctx, a, entry)
	if err != nil {
		return app.TurnaroundResult{}, err
	}
	if out.Image == nil {
		if decision != nil {
			return app.TurnaroundResult{}, domain.ErrConflict
		}
		return out, nil
	}
	choice := makeTurnaround(out.Target, *out.Image)
	choice.OperationID, choice.OutputID = out.OperationID, out.OutputID
	creator := biblewire.Actor(actor)
	project := a.Scope.ProjectID
	if decision != nil {
		if *out.Image != *decision {
			return app.TurnaroundResult{}, domain.ErrConflict
		}
		saved, e := b.definitions.AdoptTurnaround(ctx, creator, project, choice)
		if e != nil {
			return app.TurnaroundResult{}, businessError(e)
		}
		out.ConfirmedVersionID = saved.ConfirmedVersionID
	} else {
		saved, e := pgbible.ReadTurnaroundAdoption(ctx, b.db, creator, project, choice)
		if e != nil {
			return app.TurnaroundResult{}, businessError(e)
		}
		if saved != nil {
			out.ConfirmedVersionID = saved.ConfirmedVersionID
		}
	}
	if out.ConfirmedVersionID != nil {
		out.Status = "adopted"
	}
	return out, nil
}
