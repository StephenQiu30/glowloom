package script_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	labels "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

type speakerLookup struct {
	app.CharacterReferences
	calls *int
}

func (l speakerLookup) Reference(ctx context.Context, a app.Actor, p, id uuid.UUID, v *uuid.UUID) (app.CharacterReference, error) {
	(*l.calls)++
	return l.CharacterReferences.Reference(ctx, a, p, id, v)
}

func TestInventoryExplicitSpeakerScopeReplayAndUnbind(t *testing.T) {
	db, owner := scriptTestDB(t)
	user, pid := scriptActorProject(t, owner)
	other, otherID := scriptActorProject(t, owner)
	ctx := t.Context()
	actor := scriptActor(user)
	calls := 0
	store := pg.NewSourceStoreWithCharacters(db, scriptFixtureProjectAccess, func(tx *gorm.DB) app.CharacterReferences {
		return speakerLookup{biblewire.ProvideScriptCharacterReferences(tx), &calls}
	}).WithObjectLocations(scriptwire.ProvideScriptObjectLocations).WithEditionImpact(agentwire.EpisodeImpact)
	identities := bible.NewService(biblewire.ProvideBibleStoreWithObjects(db, nil, nil), time.Now)
	makeSpeaker := func(foreign bool) domain.SpeakerBinding {
		who, project := user, pid
		if foreign {
			who, project = other, otherID
		}
		cmd := bible.Command{Key: uuid.New(), RequestID: uuid.New(), ProjectID: project, Kind: labels.KindCharacter, Action: "create", Character: &bible.CharacterInput{Name: "Alice Stone"}}
		created, err := identities.Change(ctx, biblewire.Actor(who), cmd)
		require.NoError(t, err)
		pinned, err := identities.Change(ctx, biblewire.Actor(who), bible.Command{Key: uuid.New(), RequestID: uuid.New(), ProjectID: project, EntryID: created.EntryID, ExpectedRevision: created.Revision, Action: "confirm", Kind: created.Kind})
		require.NoError(t, err)
		return domain.SpeakerBinding{CharacterID: created.EntryID, VersionID: *pinned.ConfirmedVersionID}
	}
	alice, foreign := makeSpeaker(false), makeSpeaker(true)
	sources := app.NewSourceService(store, &sourceObjects{data: make(map[string][]byte)}, time.Now)
	_, input := sourceCommand()
	input.ProjectID = pid
	input.Sources[0].Status = domain.SourceStatusReady
	input.Sources[0].Document.Content[0].Content[0].Text = "## EPISODE 1\n### INT. HALL – NIGHT\n**ALICE (ON TERMINAL)**\n\nHello.\n**ALICE**\nGoodbye.\n**ALICE**\nWait!"
	saved, err := sources.Write(ctx, actor, input)
	require.NoError(t, err)
	view, err := store.Episodes(ctx, actor, pid, saved.VersionID)
	require.NoError(t, err)
	formal, err := store.ConfirmSplit(ctx, actor, app.SplitCommand{ProjectID: pid, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: saved.ScriptRevision, CandidateSetID: saved.SplitSetID, Boundaries: view.Candidate.Boundaries}, time.Now().UTC())
	require.NoError(t, err)
	episode := formal.Episodes[0].ID
	_, err = app.NewAdoptService(store, time.Now).Adopt(ctx, actor, app.AdoptCommand{ProjectID: pid, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: formal.ScriptRevision, ExpectedSplitRevision: formal.SplitRevision})
	require.NoError(t, err)
	inventory := app.NewInventoryService(sources, app.NewEpisodeService(store, sources, time.Now), app.NewHistoryService(store, sources), store)
	read := func() (app.InventoryPreview, app.InventoryCommand) {
		v, err := inventory.Preview(ctx, actor, pid, episode)
		require.NoError(t, err)
		require.Len(t, v.Characters, 1)
		require.Len(t, v.Lines, 4)
		require.Equal(t, &alice.CharacterID, v.Lines[1].SpeakerCandidateID)
		c := app.InventoryCommand{VersionID: v.VersionID, Key: uuid.New(), Revision: v.Revision, EpisodeID: episode, EpisodeRevision: v.EpisodeRevision, BaseVersion: v.BaseVersion, SourceHash: v.SourceHash, AckInvalidate: true}
		for _, line := range v.Lines {
			c.Choices = append(c.Choices, domain.LineChoice{Key: line.Key, Type: line.Suggested})
		}
		return v, c
	}
	v, c := read()
	require.Nil(t, v.Lines[1].SpeakerBinding)
	for _, bad := range []domain.SpeakerBinding{foreign, {CharacterID: alice.CharacterID, VersionID: uuid.New()}} {
		c.Choices[1].SpeakerBinding = &bad
		_, err = inventory.Confirm(ctx, actor, pid, c)
		require.ErrorIs(t, err, app.ErrConflict)
	}
	c.Choices[1].SpeakerBinding = &alice
	c.Choices[3].SpeakerBinding = &alice
	savedPin, err := inventory.Confirm(ctx, actor, pid, c)
	require.NoError(t, err)
	// Save and confirm independently authorize a pinned identity once per pass.
	require.Equal(t, 2, calls)
	again, err := inventory.Confirm(ctx, actor, pid, c)
	require.NoError(t, err)
	require.Equal(t, savedPin.StructureID, again.StructureID)
	_, err = inventory.Confirm(ctx, scriptActor(other), pid, c)
	require.Error(t, err)
	c.Choices[2].SpeakerBinding = &alice
	_, err = inventory.Confirm(ctx, actor, pid, c)
	require.Error(t, err)
	after, unbind := read()
	require.Equal(t, &alice, after.Lines[1].SpeakerBinding)
	require.Nil(t, after.Lines[2].SpeakerBinding)
	unbind.Choices[1].ClearSpeaker = true
	_, err = inventory.Confirm(ctx, actor, pid, unbind)
	require.NoError(t, err)
	unbound, _ := read()
	require.Nil(t, unbound.Lines[1].SpeakerBinding)
	require.Equal(t, &alice, unbound.Lines[3].SpeakerBinding)
}
