package agent

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/google/uuid"

	agentpg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	biblepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/adapter/postgres"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	setting "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// WithProjectDefinitions binds the project owner used by the creator's
// confirmation action. It does not grant the model a write tool.
func (b *Boundary) WithProjectDefinitions(owner *bible.Service) *Boundary {
	b.definitions = owner
	return b
}

func candidateFromDelivery(delivery draftDelivery, i int, n graph.Node) (bible.DraftCandidate, error) {
	var out bible.DraftCandidate
	card := delivery.Nodes[i]
	if n.ID != card.NodeID || delivery.CommandID == uuid.Nil || card.Position != i || card.NodeID != draftNodeID(delivery.CommandID, i) || card.ShotID != nil || (n.NodeType != graph.NodeTypeText && n.NodeType != graph.NodeTypeImage) {
		return out, domain.ErrNotFound
	}
	switch card.Kind {
	case "character":
		out.Kind = setting.KindCharacter
	case "scene":
		out.Kind = setting.KindLocation
	case "prop":
		out.Kind = setting.KindProp
	default:
		return out, domain.ErrNotFound
	}
	out.Name = strings.TrimSpace(strings.TrimPrefix(n.Title, draftCardLabels[card.Kind]+" · "))
	evidence, content := draftContent(delivery.CommandID, n)
	if n.NodeType == graph.NodeTypeImage {
		out.Name = strings.TrimSpace(n.Title)
		out.Description = evidence
	} else if n.Config.Composer != nil {
		input, err := n.TextInput()
		if err != nil {
			return out, domain.ErrConflict
		}
		out.Description = strings.TrimSpace(input.PlainText)
	} else if n.Config.Text != nil {
		out.Description = strings.TrimSpace(*n.Config.Text)
	}

	if content == "" || out.Name == "" || out.Description == "" {
		return out, domain.ErrConflict
	}
	out.Source = bible.DraftOrigin{CanvasID: delivery.CanvasID, CommandID: delivery.CommandID, NodeID: n.ID, Digest: domain.ContentHash([]any{content, out.Kind, n.Title})}
	return out, nil
}

type draftPreview struct {
	bible.DraftCandidate
	quote, quoteDigest string
}

// A view lives for one HTTP request. Confirmation always reads a fresh view
// so intervening edits invalidate the submitted digest.
type draftView struct {
	delivery      draftDelivery
	items         map[uuid.UUID]bible.DraftCandidate
	order         []uuid.UUID
	book, excerpt string
}

func (b *Boundary) loadDraftView(ctx context.Context, actor identity.Principal, a domain.Authority, node uuid.UUID) (draftView, error) {
	var out draftView
	if b.definitions == nil {
		return out, domain.ErrUnavailable
	}
	if a.Scope.ActorID != actor.ID || a.Scope.OrgID != actor.OrgID || a.Scope.ScopeID != actor.ScopeID {
		return out, domain.ErrNotFound
	}
	if a.Scope.CanvasID == nil || node == uuid.Nil {
		return out, domain.ErrNotFound
	}
	id := *a.Scope.CanvasID
	raw, err := agentpg.ReadAssetDraftReceipt(ctx, b.db, a.RootRunID, id, node)
	if err != nil {
		return out, err
	}
	var delivery draftDelivery
	if err = json.Unmarshal(raw, &delivery); err != nil || delivery.CanvasID != id || delivery.BriefID != nil {
		return out, domain.ErrNotFound
	}
	var book, excerpt string
	if delivery.Source != nil {
		if book, excerpt, err = b.scriptSelection(ctx, a.Scope, *delivery.Source); err != nil {
			return out, err
		}
	}
	target, err := b.canvasTargetScope(ctx, b.db, a.Scope)
	if err != nil {
		return out, err
	}
	out.delivery, out.book, out.excerpt = delivery, book, excerpt
	out.items = make(map[uuid.UUID]bible.DraftCandidate)
	if delivery.Status == "staged" {
		for i := range delivery.Candidates {
			candidate, err := stagedCandidate(delivery, a.RootRunID, i)
			if err != nil {
				return draftView{}, err
			}
			key := candidate.Source.NodeID
			out.items[key] = candidate
			out.order = append(out.order, key)
		}
		if _, ok := out.items[node]; !ok {
			return draftView{}, domain.ErrNotFound
		}
		return out, nil
	}
	state, err := b.production(b.db).LoadYjs(ctx, app.Principal(target), id)
	if err != nil {
		return out, businessError(err)
	}
	if state.Document.ProjectID != target.ProjectID || !state.Document.Permissions.Write {
		return out, domain.ErrNotFound
	}
	if len(delivery.Nodes) == 0 || len(delivery.Nodes) > maxDraftCards {
		return out, domain.ErrNotFound
	}
	live := make(map[uuid.UUID]graph.Node, len(state.CommandDocument.Nodes))
	for _, n := range state.CommandDocument.Nodes {
		live[n.ID] = n
	}
	for i, card := range delivery.Nodes {
		out.order = append(out.order, card.NodeID)
		candidate, err := candidateFromDelivery(delivery, i, live[card.NodeID])
		if err != nil {
			if card.NodeID == node {
				return draftView{}, err
			}
			continue
		}
		out.items[card.NodeID] = candidate
	}
	if _, ok := out.items[node]; !ok {
		return draftView{}, domain.ErrNotFound
	}
	return out, nil
}

// PreviewAssetDraftBatch shares one permission check, excerpt and live document
// only among nodes on the same immutable delivery. Never return a partial list.
func (b *Boundary) PreviewAssetDraftBatch(ctx context.Context, actor identity.Principal, a domain.Authority, node uuid.UUID) ([]app.AssetDraft, error) {
	view, err := b.loadDraftView(ctx, actor, a, node)
	if err != nil {
		return nil, err
	}
	if view.delivery.Source == nil || len(view.items) != len(view.order) {
		return nil, domain.ErrNotFound
	}
	rows := make([]app.AssetDraft, 0, len(view.items))
	for _, key := range view.order {
		row, err := b.resolveCandidate(ctx, actor, a, view, key, nil)
		if err != nil {
			return nil, err
		}
		rows = append(rows, row)
	}
	return rows, nil
}

// AssetDraft copies an explicitly reviewed snapshot. The project store checks
// membership, target revision and prior decisions inside the same transaction.
func (b *Boundary) AssetDraft(ctx context.Context, actor identity.Principal, a domain.Authority, node uuid.UUID, decision *app.AssetDraftDecision) (app.AssetDraft, error) {
	view, err := b.loadDraftView(ctx, actor, a, node)
	if err != nil {
		return app.AssetDraft{}, err
	}
	return b.resolveCandidate(ctx, actor, a, view, node, decision)
}

func (b *Boundary) resolveCandidate(ctx context.Context, actor identity.Principal, a domain.Authority, view draftView, node uuid.UUID, decision *app.AssetDraftDecision) (app.AssetDraft, error) {
	var result app.AssetDraft
	candidate, ok := view.items[node]
	if node == uuid.Nil || !ok || candidate.Source.NodeID != node {
		return result, domain.ErrNotFound
	}
	var err error
	preview := draftPreview{DraftCandidate: candidate}
	conflict := view.excerpt != "" && candidate.Kind == setting.KindProp && script.ScreenplayVehicleOwnerConflict(view.book, candidate.Name)
	if view.excerpt != "" && !conflict {
		preview.quote = script.ScreenplayAssetEvidence(view.book, view.excerpt, string(candidate.Kind), candidate.Name)
		if preview.quote != "" {
			preview.quoteDigest = domain.ContentHash([]any{a.Scope.ProjectID, view.delivery.Source, candidate.Source.Digest, preview.quote})
		}
	}
	if decision != nil && decision.LookSplitSetID != nil {
		if candidate.Kind != setting.KindCharacter || decision.TargetID != nil || decision.ExpectedRevision != 0 {
			return result, domain.ErrInvalid
		}
		if candidate.Source.Digest != decision.Digest {
			return result, domain.ErrConflict
		}
		preview.Looks, err = b.draftLooks(ctx, a.Scope, view.delivery.Source, *decision.LookSplitSetID, candidate.Name)
		if err != nil {
			return result, err
		}
	}
	d := preview.DraftCandidate
	d.ProjectID = a.Scope.ProjectID
	result = app.AssetDraft{NodeID: node, CanvasID: d.Source.CanvasID, Kind: string(d.Kind), Digest: d.Source.Digest, Name: d.Name, Description: d.Description, ScriptEvidence: preview.quote, ScriptEvidenceDigest: preview.quoteDigest, ScriptOwnerConflict: conflict}
	author := biblewire.Actor(actor)
	var saved *bible.Receipt
	if decision == nil {
		saved, err = biblepg.ReadDraftAdoption(ctx, b.db, author, d.ProjectID, d.Kind, d.Source)
	} else {
		if decision.Digest == "" || decision.TargetID == nil && decision.ExpectedRevision != 0 || decision.TargetID != nil && (*decision.TargetID == uuid.Nil || decision.ExpectedRevision < 1) {
			return app.AssetDraft{}, domain.ErrInvalid
		}
		if decision.Digest != d.Source.Digest {
			return app.AssetDraft{}, domain.ErrConflict
		}
		if decision.ScriptEvidenceDigest != "" {
			if decision.TargetID != nil {
				return app.AssetDraft{}, domain.ErrInvalid
			}
			if decision.ScriptEvidenceDigest != preview.quoteDigest || preview.quote == "" {
				return app.AssetDraft{}, domain.ErrConflict
			}
			d.Description = preview.quote
			result.Description = preview.quote
		}
		if decision.TargetID != nil {
			d.EntryID = *decision.TargetID
			d.ExpectedRevision = decision.ExpectedRevision
		}
		var r bible.Receipt
		r, err = b.definitions.AdoptDraft(ctx, author, d)
		saved = &r
	}
	if err != nil {
		return app.AssetDraft{}, businessError(err)
	}
	if saved != nil {
		if saved.Draft == nil || saved.ConfirmedVersionID == nil || *saved.ConfirmedVersionID != saved.VersionID {
			return app.AssetDraft{}, domain.ErrConflict
		}
		result.EntryID = &saved.EntryID
		result.VersionID = &saved.VersionID
		result.Revision = saved.Revision
		result.AdoptedDigest = saved.Draft.Digest
	}
	return result, nil
}
