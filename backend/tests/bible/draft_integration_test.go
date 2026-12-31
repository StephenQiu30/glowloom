package bible_test

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/adapter/postgres"
	scriptobjects "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/objects"
	scriptpg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	scriptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	scriptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
)

func TestAdoptDraftDeduplicatesAliasesAndPreservesReceipts(t *testing.T) {
	db, owner := bibleTestDB(t)
	actor, project := bibleActorProject(t, owner)
	service := app.NewService(bibleStore(db), time.Now)
	ctx := t.Context()
	d := app.DraftCandidate{Source: app.DraftOrigin{CanvasID: uuid.New(), CommandID: uuid.New(), NodeID: uuid.New(), Digest: strings.Repeat("a", 64)}, ProjectID: project, Kind: domain.KindCharacter, Name: "Mae Park", Description: "Black coat."}
	first, err := service.AdoptDraft(ctx, bibleActor(actor), d)
	require.NoError(t, err)
	require.Equal(t, first.VersionID, *first.ConfirmedVersionID)
	replay, err := service.AdoptDraft(ctx, bibleActor(actor), d)
	require.NoError(t, err)
	require.Equal(t, first, replay)
	d.Source.Digest = strings.Repeat("b", 64)
	_, err = service.AdoptDraft(ctx, bibleActor(actor), d)
	require.ErrorIs(t, err, app.ErrIdempotencyConflict)
	d.EntryID = first.EntryID
	current := first
	for _, input := range [][2]string{{"MAE", "Blue bag."}, {"Mae", "Black coat."}, {"MAE PARK", "Blue bag."}} {
		d.Source.NodeID = uuid.New()
		d.ExpectedRevision = current.Revision
		d.Name, d.Description = input[0], input[1]
		current, err = service.AdoptDraft(ctx, bibleActor(actor), d)
		require.NoError(t, err)
		require.Equal(t, first.EntryID, current.EntryID)
	}
	require.EqualValues(t, 2, current.Revision)
	require.EqualValues(t, 2, current.VersionNumber)
	receipt, err := service.AdoptDraft(ctx, bibleActor(actor), d)
	require.NoError(t, err)
	require.Equal(t, current, receipt)
	detail, err := service.Find(ctx, bibleActor(actor), project, domain.KindCharacter, first.EntryID)
	require.NoError(t, err)
	require.Equal(t, "Mae Park", detail.Current.Character.Name)
	require.Equal(t, []string{"MAE"}, detail.Current.Character.Aliases)
	require.Equal(t, "Black coat.\nBlue bag.", detail.Current.Character.Description)
	d.Source.NodeID = uuid.New()
	d.ExpectedRevision = first.Revision
	_, err = service.AdoptDraft(ctx, bibleActor(actor), d)
	require.ErrorIs(t, err, app.ErrConflict)
}

func TestAdoptDraftCommitsScopedLooksWithTheInitialVersion(t *testing.T) {
	db, owner := bibleTestDB(t)
	actor, project := bibleActorProject(t, owner)
	sources := scriptpg.NewSourceStoreWithCharacters(db, func(tx *gorm.DB) scriptapp.ProjectAccess { return bibleScriptAccess(bibleFixtureProjectAccess(tx)) }, func(tx *gorm.DB) scriptapp.CharacterReferences {
		return characterBridge{pg.NewReferences(tx, bibleFixtureContentAccess(tx))}
	}).WithObjectLocations(scriptwire.ProvideScriptObjectLocations)
	saved, err := scriptapp.NewSourceService(sources, scriptobjects.NewRoutedStorage(businessStorageRegistry(t), pgmedia.NewStorageRoutes(db)), time.Now).Write(t.Context(), bibleScriptActor(actor), scriptapp.SourceCommand{ProjectID: project, Key: uuid.New(), RequestID: uuid.New(), Action: "create", RightsConfirmed: true, Sources: []scriptapp.SourceInput{{Kind: "chapter", Title: "历史原文", Status: "draft", Document: scriptdomain.RichDocument{Type: "doc", Content: []scriptdomain.RichDocument{{Type: "paragraph", Content: []scriptdomain.RichDocument{{Type: "text", Text: "王总：你好😀"}}}}}}}})
	if err != nil {
		t.Fatal(err)
	}
	view, err := sources.Episodes(t.Context(), bibleScriptActor(actor), project, saved.VersionID)
	if err != nil {
		t.Fatal(err)
	}
	formal, err := sources.ConfirmSplit(t.Context(), bibleScriptActor(actor), scriptapp.SplitCommand{ProjectID: project, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: 1, ExpectedSplitRevision: 0, CandidateSetID: saved.SplitSetID, Boundaries: view.Candidate.Boundaries}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	withScopes := app.NewService(pg.NewStore(db, pg.Factories{Access: bibleFixtureContentAccess, Scopes: func(tx *gorm.DB) app.ScriptScopes {
		return currentBibleScopes{scriptpg.NewBibleScopes(tx, bibleScriptAccess(bibleFixtureProjectAccess(tx)))}
	}}), time.Now)

	ctx := t.Context()
	d := app.DraftCandidate{ProjectID: project, Source: app.DraftOrigin{CanvasID: uuid.New(), CommandID: uuid.New(), NodeID: uuid.New(), Digest: strings.Repeat("d", 64)}, Kind: domain.KindCharacter, Name: "王总", Description: "剧本角色", Looks: []app.LookInput{{Name: "白衬衫", Description: "王总身穿白衬衫", AppliesTo: []domain.LookScope{{EpisodeID: uuid.New()}}}}}
	_, err = withScopes.AdoptDraft(ctx, bibleActor(actor), d)
	require.Error(t, err)
	d.Looks[0].AppliesTo[0].EpisodeID = formal.Episodes[0].ID
	d.Looks[0].Default = true
	_, err = withScopes.AdoptDraft(ctx, bibleActor(actor), d)
	require.ErrorIs(t, err, domain.ErrInvalidContent)
	d.Looks[0].Default = false
	d.Kind = domain.KindProp
	_, err = withScopes.AdoptDraft(ctx, bibleActor(actor), d)
	require.ErrorIs(t, err, domain.ErrInvalidContent)
	d.Kind = domain.KindCharacter
	first, err := withScopes.AdoptDraft(ctx, bibleActor(actor), d)
	require.NoError(t, err)
	replay, err := withScopes.AdoptDraft(ctx, bibleActor(actor), d)
	require.NoError(t, err)
	require.Equal(t, first, replay)
	require.Equal(t, first.VersionID, *first.ConfirmedVersionID)
	detail, err := withScopes.Find(ctx, bibleActor(actor), project, domain.KindCharacter, first.EntryID)
	require.NoError(t, err)
	looks := detail.Current.Character.Looks
	require.Len(t, looks, 2)
	require.True(t, looks[0].Default)
	require.False(t, looks[1].Default)
	require.Equal(t, "白衬衫", looks[1].Name)
	require.Equal(t, d.Looks[0].AppliesTo, looks[1].AppliesTo)
	d.Looks[0].Name = "蓝衬衫"
	_, err = withScopes.AdoptDraft(ctx, bibleActor(actor), d)
	require.ErrorIs(t, err, app.ErrIdempotencyConflict)
	d.Source.NodeID = uuid.New()
	d.EntryID = first.EntryID
	d.ExpectedRevision = first.Revision
	_, err = withScopes.AdoptDraft(ctx, bibleActor(actor), d)
	require.ErrorIs(t, err, domain.ErrInvalidContent)
}
