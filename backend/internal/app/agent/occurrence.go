package agent

import (
	"context"
	"errors"

	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	pgscript "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	sources "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

// The same search capability has a structured mode. It cannot list rejected
// matches, edit reviews or combine a ranked search with an exhaustive query.
const occurrenceSchema = `{"type":"object","properties":{"timeline":{"type":"boolean"},"subject_id":{"type":"string","format":"uuid"},"episode_id":{"type":"string","format":"uuid"},"scene_key":{"type":"string","format":"uuid"},"relation":{"type":"string","enum":["visible","voice","mentioned","uses","holds","hands_over","learns","parent_of", "siblings", "spouse", "allies", "opposes", "betrays", "deceives", "protects","shield_motive","revenge_motive","impersonates","identity_reveal"]},"narrative":{"type":"string","enum":["present","flashback","dream","plan"]},"through_episode":{"type":"string","format":"uuid"},"through_scene":{"type":"string","format":"uuid"},"cursor":{"type":"string","maxLength":160},"limit":{"type":"integer","minimum":1,"maximum":8}},"additionalProperties":false}`

type evidenceLookup struct {
	evidence.Query
	Occurrences *script.OccurrenceQuery `json:"occurrences,omitempty"`
}

type occurrenceResult struct {
	evidence.Result
	Revision    string                `json:"occurrence_revision"`
	Occurrences script.OccurrencePage `json:"occurrences"`
}

func searchOccurrences(ctx context.Context, tx *gorm.DB, s domain.Scope, input evidenceLookup) (occurrenceResult, error) {
	q := *input.Occurrences
	if q.Queue || q.Limit < 0 || q.Limit > 8 || input.Text != "" || input.EpisodeID != nil || input.ShotID != nil || input.AfterPart != 0 || input.Limit != 0 || len(input.Kinds) > 0 {
		return occurrenceResult{}, domain.ErrInvalid
	}
	if q.Limit == 0 {
		q.Limit = 4
	}
	store := pgscript.NewSourceStore(tx, func(inner *gorm.DB) script.ProjectAccess {
		return scriptwire.ProjectAccess(scopewire.ProvideWorkerProjectContentAccess(inner))
	})
	page, err := store.Occurrences(ctx, scriptwire.Actor(app.Principal(s)), s.ProjectID, q)
	switch {
	case errors.Is(err, script.ErrNotFound):
		return occurrenceResult{}, domain.ErrNotFound
	case errors.Is(err, script.ErrConflict):
		return occurrenceResult{}, domain.ErrConflict
	case errors.Is(err, sources.ErrInvalidStructure):
		return occurrenceResult{}, domain.ErrInvalid
	case err != nil:
		return occurrenceResult{}, err
	}
	out := occurrenceResult{Revision: page.Revision, Occurrences: page, Result: evidence.Result{RetrievalMode: "occurrences", Status: "no_match", Items: []evidence.Item{}}}
	seen := map[evidence.Reference]bool{}
	for _, fact := range page.Items {
		for _, proof := range fact.Evidence {
			ref := evidence.Reference{Kind: proof.Kind, ID: proof.ID, Part: max(1, proof.Part)}
			if seen[ref] {
				continue
			}
			seen[ref] = true
			result, err := evidencepg.Read(tx, s.ProjectID, ref)
			if err != nil {
				return occurrenceResult{}, err
			}
			if result.Status != "ok" || len(result.Items) != 1 || result.Items[0].Revision != fact.Position.VersionNo {
				return occurrenceResult{}, domain.ErrConflict
			}
			pin := result.Items[0]
			parent := fact.Position.SceneKey
			if proof.Kind == "episode_passage" {
				parent = page.VersionID
			}
			if proof.Kind == "scene" {
				parent = fact.Position.EpisodeID
			}
			if pin.ParentID == nil || *pin.ParentID != parent {
				return occurrenceResult{}, domain.ErrConflict
			}
			out.Items = append(out.Items, pin)
			out.Status = "ok"
		}
	}
	return out, nil
}
