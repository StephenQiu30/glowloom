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

func candidateFromDelivery(delivery draftDelivery, n graph.Node) (bible.DraftCandidate, error) {
	var out bible.DraftCandidate
	for i, card := range delivery.Nodes {
		if n.ID != card.NodeID {
			continue
		}
		if delivery.CommandID == uuid.Nil || card.Position != i || card.NodeID != draftNodeID(delivery.CommandID, i) || card.ShotID != nil || n.NodeType != graph.NodeTypeText {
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
		if n.Config.Composer != nil {
			input, err := n.TextInput()
			if err != nil {
				return out, domain.ErrConflict
			}
			out.Description = strings.TrimSpace(input.PlainText)
		} else if n.Config.Text != nil {
			out.Description = strings.TrimSpace(*n.Config.Text)
		}
		content := episodeShotDigest(delivery.CommandID, n)
		if content == "" || out.Name == "" || out.Description == "" {
			return out, domain.ErrConflict
		}
		out.Source = bible.DraftOrigin{CanvasID: delivery.CanvasID, CommandID: delivery.CommandID, NodeID: n.ID, Digest: domain.ContentHash([]any{content, out.Kind, n.Title})}
		return out, nil
	}
	return out, domain.ErrNotFound
}

type draftPreview struct {
	bible.DraftCandidate
	quote, quoteDigest string
}

func (b *Boundary) readAssetCandidate(ctx context.Context, a domain.Authority, node uuid.UUID, decision *app.AssetDraftDecision) (draftPreview, error) {
	var out draftPreview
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
	state, err := b.production(b.db).LoadYjs(ctx, app.Principal(target), id)
	if err != nil {
		return out, businessError(err)
	}
	if state.Document.ProjectID != target.ProjectID || !state.Document.Permissions.Write {
		return out, domain.ErrNotFound
	}
	for _, n := range state.CommandDocument.Nodes {
		if n.ID == node {
			candidate, err := candidateFromDelivery(delivery, n)
			if err != nil {
				return out, err
			}
			out.DraftCandidate = candidate
			if excerpt != "" {
				out.quote = script.ScreenplayAssetEvidence(book, excerpt, string(candidate.Kind), candidate.Name)
				if out.quote != "" {
					out.quoteDigest = domain.ContentHash([]any{a.Scope.ProjectID, delivery.Source, candidate.Source.Digest, out.quote})
				}
			}
			if decision == nil || decision.LookSplitSetID == nil {
				return out, nil
			}
			if candidate.Kind != setting.KindCharacter || decision.TargetID != nil || decision.ExpectedRevision != 0 {
				return out, domain.ErrInvalid
			}
			if candidate.Source.Digest != decision.Digest {
				return out, domain.ErrConflict
			}
			out.Looks, err = b.draftLooks(ctx, a.Scope, delivery.Source, *decision.LookSplitSetID, candidate.Name)
			return out, err
		}
	}
	return out, domain.ErrNotFound
}

// AssetDraft copies an explicitly reviewed snapshot. The project store checks
// membership, target revision and prior decisions inside the same transaction.
func (b *Boundary) AssetDraft(ctx context.Context, actor identity.Principal, a domain.Authority, node uuid.UUID, decision *app.AssetDraftDecision) (app.AssetDraft, error) {
	var result app.AssetDraft
	if b.definitions == nil {
		return result, domain.ErrUnavailable
	}
	if a.Scope.ActorID != actor.ID || a.Scope.OrgID != actor.OrgID || a.Scope.ScopeID != actor.ScopeID {
		return result, domain.ErrNotFound
	}
	preview, err := b.readAssetCandidate(ctx, a, node, decision)
	if err != nil {
		return result, err
	}
	d := preview.DraftCandidate
	d.ProjectID = a.Scope.ProjectID
	result = app.AssetDraft{NodeID: node, CanvasID: d.Source.CanvasID, Kind: string(d.Kind), Digest: d.Source.Digest, Name: d.Name, Description: d.Description, ScriptEvidence: preview.quote, ScriptEvidenceDigest: preview.quoteDigest}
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
