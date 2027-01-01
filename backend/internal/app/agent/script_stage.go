package agent

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	setting "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

const stageAssetsTool = "script_stage_assets"

type stageAssetsInput struct {
	OperationID uuid.UUID        `json:"operation_id"`
	SourceRunID uuid.UUID        `json:"source_run_id"`
	EpisodeID   uuid.UUID        `json:"episode_id"`
	Source      scriptExcerptPin `json:"source"`
	Cards       []draftCard      `json:"cards"`
}

type stagedAsset struct {
	ID       uuid.UUID `json:"candidate_id"`
	Position int       `json:"position"`
	Kind     string    `json:"kind"`
	Title    string    `json:"title"`
	Text     string    `json:"text"`
}

// A completed host call is the immutable staging record. Staging never
// prepares a Canvas command, emits a Yjs change, or confirms a definition.
func (b *Boundary) stageScriptAssets(ctx context.Context, in domain.CallInput) (domain.CallReceipt, error) {
	var input stageAssetsInput
	if in.MaxMicros != 0 || in.Call.InputHash != domain.Hash(in.Input) || decode(in.Input, &input) != nil || input.SourceRunID != in.Grant.RootRunID {
		return domain.CallReceipt{}, domain.ErrInvalid
	}
	grant, err := b.Store.ValidateGrant(ctx, in.Grant)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	if _, err = b.scriptExcerpt(ctx, grant.Scope, input.Source); err != nil {
		return domain.CallReceipt{}, err
	}
	return b.Store.ExecuteAtomicTool(ctx, stageAssetsTool, in, func(tx *gorm.DB, s domain.Scope, _ uuid.UUID) (domain.CallResult, error) {
		if err := b.requireSourceWriteTarget(ctx, tx, s); err != nil {
			return domain.CallResult{}, err
		}
		actor := scriptwire.Actor(app.Principal(s))
		view, err := sourceStore(tx).Episodes(ctx, actor, s.ProjectID, input.Source.VersionID)
		if err != nil {
			return domain.CallResult{}, businessError(err)
		}
		if view.Head.ConfirmedSetID == nil || view.VersionID != input.Source.VersionID {
			return domain.CallResult{}, domain.ErrConflict
		}
		d, err := stageDelivery(grant.RootRunID, s, input, *view.Head.ConfirmedSetID, view.Episodes)
		if err != nil {
			return domain.CallResult{}, err
		}
		raw, err := json.Marshal(d)
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: raw}, err
	})
}

func stageDelivery(run uuid.UUID, scope domain.Scope, input stageAssetsInput, split uuid.UUID, episodes []script.Episode) (draftDelivery, error) {
	pin := input.Source
	if scope.CanvasID == nil || *scope.CanvasID == uuid.Nil || input.OperationID == uuid.Nil || run == uuid.Nil || input.SourceRunID != run || input.EpisodeID == uuid.Nil || split == uuid.Nil || pin.VersionSpan || pin.EpisodeID != nil || pin.Continuity != "" || len(input.Cards) == 0 || len(input.Cards) > maxDraftCards {
		return draftDelivery{}, domain.ErrInvalid
	}
	if episodeForSpan(scope.ProjectID, split, pin, episodes) != input.EpisodeID {
		return draftDelivery{}, domain.ErrConflict
	}
	command := uuid.NewSHA1(run, []byte(stageAssetsTool))
	d := draftDelivery{Status: "staged", CanvasID: *scope.CanvasID, CommandID: command, EpisodeID: &input.EpisodeID, Source: &pin}
	for i, c := range input.Cards {
		d.Candidates = append(d.Candidates, stagedAsset{ID: stageKey(command, i), Position: i, Kind: c.Kind, Title: strings.TrimSpace(c.Title), Text: strings.TrimSpace(c.Text)})
		if _, err := stagedCandidate(d, run, i); err != nil {
			return draftDelivery{}, err
		}
	}
	return d, nil
}

func stageKey(command uuid.UUID, position int) uuid.UUID {
	return uuid.NewSHA1(command, []byte("candidate:"+strconv.Itoa(position)))
}

// Candidate IDs occupy a separate namespace. The legacy preview/adoption
// route accepts this stable key in its node slot but never navigates to it.
func stagedCandidate(d draftDelivery, run uuid.UUID, i int) (bible.DraftCandidate, error) {
	var out bible.DraftCandidate
	if d.Status != "staged" || d.CommandID != uuid.NewSHA1(run, []byte(stageAssetsTool)) || d.Source == nil || d.EpisodeID == nil || *d.EpisodeID == uuid.Nil || len(d.Nodes) > 0 || d.Revision != 0 || d.CommitSeq != 0 || i < 0 || i >= len(d.Candidates) || len(d.Candidates) > maxDraftCards {
		return out, domain.ErrNotFound
	}
	c := d.Candidates[i]
	if c.ID != stageKey(d.CommandID, i) || c.Position != i || strings.TrimSpace(c.Title) == "" || strings.TrimSpace(c.Text) == "" || utf8.RuneCountInString(c.Title) > 100 || utf8.RuneCountInString(c.Text) > 4000 {
		return out, domain.ErrInvalid
	}
	switch c.Kind {
	case "character":
		out.Kind = setting.KindCharacter
	case "scene":
		out.Kind = setting.KindLocation
	case "prop":
		out.Kind = setting.KindProp
	default:
		return out, domain.ErrInvalid
	}
	out.Name = c.Title
	out.Description, out.Prompt = assetText(c.Text)
	if out.Prompt == "" {
		out.Prompt = biblewire.VisualFallback(c.Kind, c.Title)
	}
	if out.Description == "" {
		return out, domain.ErrInvalid
	}
	out.Source = bible.DraftOrigin{CanvasID: d.CanvasID, CommandID: d.CommandID, NodeID: c.ID, Digest: domain.ContentHash([]any{d.CommandID, d.Source, d.EpisodeID, c})}
	return out, nil
}
