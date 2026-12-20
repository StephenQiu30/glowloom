package bible_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

func TestLibraryRoleCanvasPlacesSubjectAfterResizedCard(t *testing.T) {
	db, owner := deletionDatabase(t)
	actor, project := bibleActorProject(t, owner)
	ctx := t.Context()
	media := func(tx *gorm.DB) canvasapp.MediaReader {
		return bibleLegacyMedia(mediaapp.NewAssetQuery(bibleFixtureMediaStore(tx)))
	}
	canvas := canvasfixture.NewService(bibleFixtureCanvasStore(db, media))
	doc, err := canvas.Create(ctx, actor, project, uuid.NewString(), canvasapp.CreateInput{Name: "角色排版"})
	require.NoError(t, err)
	w, h, text := 712.0, 448.0, "动作设计"
	old := graph.Node{
		ID: uuid.New(), Title: "角色说明", NodeType: graph.NodeTypeText, NodeAction: graph.NodeActionResource,
		X: -95, Y: -160, Width: &w, Height: &h, Config: graph.NodeConfig{Text: &text},
	}
	before, err := canvas.Edit(ctx, actor, doc.ID, uuid.NewString(), canvasfixture.EditInput{
		ClientID: canvasfixture.ClientID, OperationVersion: 1, BaseRevision: doc.Revision,
		Operations: canvasfixture.Nodes([]graph.Node{old}),
	})
	require.NoError(t, err)
	store := deletionStore(db)
	runtime := canvasfixture.RuntimeClient(t)
	store.WithLibraryRoleCanvas(func(tx *gorm.DB) app.LibraryRoleCanvas {
		return biblewire.NewLibraryRoleCanvas(tx, media, runtime)
	})
	created, err := app.NewService(store, time.Now).Change(ctx, bibleActor(actor), app.Command{
		ProjectID: project, Key: uuid.New(), RequestID: uuid.New(),
		Kind: domain.KindCharacter, Action: app.CreateLibraryRole,
		LibraryRole: &app.LibraryRoleInput{Source: "canvas", CanvasID: doc.ID},
	})
	require.NoError(t, err)
	after, err := canvas.Get(ctx, actor, doc.ID)
	require.NoError(t, err)
	require.Len(t, after.Nodes, 2)
	for _, n := range after.Nodes {
		if n.ID == old.ID {
			require.Equal(t, before.Nodes[0], n)
			continue
		}
		require.Equal(t, created.EntryID, n.ID)
		require.Equal(t, old.X+w+120, n.X)
		require.Equal(t, old.Y, n.Y)
		require.NotNil(t, n.Width)
		require.NotNil(t, n.Height)
		require.Equal(t, 352.0, *n.Width)
		require.Equal(t, 352.0, *n.Height)
	}
}

type roleCanvasFixture struct {
	err error
}

func (f roleCanvasFixture) CreateRoleNode(context.Context, app.Actor, uuid.UUID, uuid.UUID, app.LibraryRoleInput, domain.Version) error {
	return f.err
}

func (f roleCanvasFixture) EnsureRoleNode(_ context.Context, _ app.Actor, _, _ uuid.UUID, input app.LibraryRoleInput, _ domain.Version) (uuid.UUID, error) {
	return input.CanvasID, f.err
}

func (f roleCanvasFixture) DeleteRoleNodes(context.Context, app.Actor, uuid.UUID, uuid.UUID, uuid.UUID) ([]uuid.UUID, error) {
	return nil, f.err
}

func TestLibraryRoleCanvasFailureRollsBackAndDeletionPersists(t *testing.T) {
	db, owner := deletionDatabase(t)
	actor, project := bibleActorProject(t, owner)
	ctx := t.Context()
	store := deletionStore(db)
	canvas := roleCanvasFixture{err: errors.New("canvas unavailable")}
	store.WithLibraryRoleCanvas(func(*gorm.DB) app.LibraryRoleCanvas { return canvas })
	service := app.NewService(store, time.Now)
	input := app.Command{
		ProjectID: project, Key: uuid.New(), RequestID: uuid.New(),
		Kind: domain.KindCharacter, Action: app.CreateLibraryRole,
		LibraryRole: &app.LibraryRoleInput{Source: "canvas", CanvasID: uuid.New()},
	}
	if _, err := service.Change(ctx, bibleActor(actor), input); !errors.Is(err, canvas.err) {
		t.Fatalf("canvas failure should abort creation: %v", err)
	}
	canvas.err = nil
	created, err := service.Change(ctx, bibleActor(actor), input)
	if err != nil {
		t.Fatal(err)
	}
	list := app.ListInput{ProjectID: project, Kind: domain.KindCharacter}
	page, err := service.List(ctx, bibleActor(actor), list)
	if err != nil || len(page.Entries) != 1 || page.Entries[0].Name != "未命名角色 1" {
		t.Fatalf("expected one role after retry: %+v %v", page.Entries, err)
	}
	open := app.Command{
		ProjectID: project, Key: uuid.New(), RequestID: uuid.New(),
		Kind: domain.KindCharacter, Action: app.OpenLibraryRole,
		EntryID: created.EntryID, ExpectedRevision: created.Revision, LibraryRole: input.LibraryRole,
	}
	opened, err := service.Change(ctx, bibleActor(actor), open)
	if err != nil || opened.Revision != created.Revision || opened.VersionID != created.VersionID ||
		len(opened.CanvasIDs) != 1 || opened.CanvasIDs[0] != input.LibraryRole.CanvasID {
		t.Fatalf("opening a role must preserve its version: %+v %v", opened, err)
	}
	deletion := app.Command{
		ProjectID: project, Key: uuid.New(), RequestID: uuid.New(),
		Kind: domain.KindCharacter, Action: app.DeleteLibraryRole,
		EntryID: created.EntryID, ExpectedRevision: created.Revision,
	}
	canvas.err = errors.New("canvas removal unavailable")
	if _, err := service.Change(ctx, bibleActor(actor), deletion); !errors.Is(err, canvas.err) {
		t.Fatalf("canvas failure should abort deletion: %v", err)
	}
	page, err = service.List(ctx, bibleActor(actor), list)
	if err != nil || len(page.Entries) != 1 {
		t.Fatalf("expected role to remain after failure: %+v %v", page.Entries, err)
	}
	canvas.err = nil
	deleted, err := service.Change(ctx, bibleActor(actor), deletion)
	if err != nil || deleted.EntryID != created.EntryID || deleted.Revision != created.Revision+1 {
		t.Fatalf("expected one successful deletion: %+v %v", deleted, err)
	}
	page, err = app.NewService(store, time.Now).List(ctx, bibleActor(actor), list)
	if err != nil || len(page.Entries) != 0 {
		t.Fatalf("role returned after reloading: %+v %v", page.Entries, err)
	}
}
