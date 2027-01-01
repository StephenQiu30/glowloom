package agent

import (
	"context"
	"strings"

	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	setting "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

// The caller can opt into a confirmed split, never submit a look, source
// passage, or episode list. Resolve these outside the adoption transaction.
func (b *Boundary) draftLooks(ctx context.Context, scope domain.Scope, pin *scriptExcerptPin, split uuid.UUID, name string) ([]bible.LookInput, error) {
	if pin == nil || pin.VersionSpan || pin.EpisodeID != nil || split == uuid.Nil {
		return nil, domain.ErrInvalid
	}
	if b.sourceOwner == nil {
		return nil, domain.ErrUnavailable
	}
	actor := scriptwire.Actor(app.Principal(scope))
	view, err := sourceStore(b.db).Episodes(ctx, actor, scope.ProjectID, pin.VersionID)
	if err != nil {
		return nil, businessError(err)
	}
	if view.Head.ConfirmedSetID == nil || *view.Head.ConfirmedSetID != split || view.VersionID != pin.VersionID {
		return nil, domain.ErrConflict
	}
	if episodeForSpan(scope.ProjectID, split, *pin, view.Episodes) == uuid.Nil {
		return nil, domain.ErrConflict
	}
	var text string
	err = b.sourceOwner.VisitAdoptedSourceText(ctx, actor, scope.ProjectID, pin.VersionID, nil, func(id uuid.UUID, body string) error {
		if id != pin.SourceID || text != "" {
			return domain.ErrConflict
		}
		text = body
		return nil
	})
	if err != nil {
		return nil, businessError(err)
	}
	if text == "" {
		return nil, domain.ErrConflict
	}
	cues, err := script.ScreenplayLookCues(text, view.Episodes, name)
	if err != nil {
		return nil, businessError(err)
	}
	return scopedLooks(cues), nil
}

func episodeForSpan(project, split uuid.UUID, pin scriptExcerptPin, episodes []script.Episode) uuid.UUID {
	var found uuid.UUID
	for _, ep := range episodes {
		if ep.IsDelete || ep.ProjectID != project || ep.VersionID != pin.VersionID || ep.SplitSetID != split || ep.ID == uuid.Nil {
			return uuid.Nil
		}
		if ep.Start == pin.Start && ep.End == pin.End {
			if found != uuid.Nil {
				return uuid.Nil
			}
			found = ep.ID
		}
	}
	return found
}

const lookCuePrefix = "原文造型线索 “"

func scopedLooks(cues []script.LookCue) []bible.LookInput {
	var looks []bible.LookInput
	index := map[string]int{}
	for _, cue := range cues {
		key := strings.ToLower(cue.Name)
		i, ok := index[key]
		if !ok {
			if len(looks) >= setting.MaxLooks-1 {
				continue
			}
			i = len(looks)
			index[key] = i
			looks = append(looks, bible.LookInput{Name: cue.Name, Description: lookCuePrefix + cue.Quote + "”。"})
		}
		look := &looks[i]
		if n := len(look.AppliesTo); n == 0 || look.AppliesTo[n-1].EpisodeID != cue.EpisodeID {
			look.AppliesTo = append(look.AppliesTo, setting.LookScope{EpisodeID: cue.EpisodeID})
		}
	}
	return looks
}
