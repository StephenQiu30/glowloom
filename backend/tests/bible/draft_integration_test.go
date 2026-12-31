package bible_test

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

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
