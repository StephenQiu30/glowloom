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

func (f roleCanvasFixture) EnsureAssetNode(_ context.Context, _ app.Actor, _, _ uuid.UUID, input app.LibraryRoleInput, _ domain.Version) (uuid.UUID, error) {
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

func TestLibraryAssetOpenDeduplicatesAcrossDocuments(t *testing.T) {
	db, owner := deletionDatabase(t)
	actor, project := bibleActorProject(t, owner)
	ctx := t.Context()
	media := func(tx *gorm.DB) canvasapp.MediaReader {
		return bibleLegacyMedia(mediaapp.NewAssetQuery(bibleFixtureMediaStore(tx)))
	}
	canvas := canvasfixture.NewService(bibleFixtureCanvasStore(db, media))
	first, err := canvas.Create(ctx, actor, project, uuid.NewString(), canvasapp.CreateInput{Name: "制作"})
	require.NoError(t, err)
	second, err := canvas.Create(ctx, actor, project, uuid.NewString(), canvasapp.CreateInput{Name: "另一画布"})
	require.NoError(t, err)
	store := deletionStore(db)
	runtime := canvasfixture.RuntimeClient(t)
	store.WithLibraryRoleCanvas(func(tx *gorm.DB) app.LibraryRoleCanvas { return biblewire.NewLibraryRoleCanvas(tx, media, runtime) })
	service := app.NewService(store, time.Now)
	for index, c := range []app.Command{
		{Kind: domain.KindCharacter, Character: &app.CharacterInput{Name: "Eli", Description: "蓝色外套"}},
		{Kind: domain.KindLocation, Location: &domain.LocationContent{Name: "旧站台", Description: "雨夜"}},
		{Kind: domain.KindProp, Prop: &domain.PropContent{Name: "旧站台", Prompt: "车票正面"}},
		{Kind: domain.KindCharacter, Character: &app.CharacterInput{Name: "Ana", Description: "原文中穿着雨衣", Definition: domain.CharacterDefinition{MultiViewPrompt: "头肩与等高三视图"}}},
		{Kind: domain.KindLocation, Location: &domain.LocationContent{Name: "山脚", Description: "原文中下雨", Prompt: "无人雨夜空镜"}},
		{Kind: domain.KindProp, Prop: &domain.PropContent{Name: "行李箱", Description: "原文中提着箱子", Prompt: "单件，箱体与金属搭扣"}},
	} {
		c.ProjectID, c.Action, c.Key, c.RequestID = project, "create", uuid.New(), uuid.New()
		saved, err := service.Change(ctx, bibleActor(actor), c)
		require.NoError(t, err)
		cmd := app.Command{ProjectID: project, Key: uuid.New(), RequestID: uuid.New(), Action: app.OpenLibraryAsset, Kind: c.Kind, ExpectedRevision: saved.Revision + 1, EntryID: saved.EntryID, LibraryRole: &app.LibraryRoleInput{Source: "canvas", CanvasID: first.ID}}
		_, err = service.Change(ctx, bibleActor(actor), cmd)
		require.ErrorIs(t, err, app.ErrConflict)
		before, err := canvas.Get(ctx, actor, first.ID)
		require.NoError(t, err)
		require.Len(t, before.Nodes, index)
		cmd.ExpectedRevision = saved.Revision
		for n := 0; n < 3; n++ {
			if n == 2 {
				cmd.Key, cmd.RequestID, cmd.LibraryRole.CanvasID = uuid.New(), uuid.New(), second.ID
			}
			result, err := service.Change(ctx, bibleActor(actor), cmd)
			require.NoError(t, err)
			require.Equal(t, saved.VersionID, result.VersionID)
			require.Equal(t, saved.Revision, result.Revision)
			require.Equal(t, []uuid.UUID{first.ID}, result.CanvasIDs)
		}
		after, err := canvas.Get(ctx, actor, first.ID)
		require.NoError(t, err)
		require.Len(t, after.Nodes, index+1)
		require.Equal(t, before.Revision+1, after.Revision)
		found := false
		for _, node := range after.Nodes {
			if node.ID == saved.EntryID {
				found = true
				if index < 3 {
					require.NotNil(t, node.Config.Subject)
					require.NotNil(t, node.Config.Subject.Local)
					require.Equal(t, []string{"蓝色外套", "雨夜", "车票正面"}[index], node.Config.Subject.Local.Description)
					continue
				}
				require.Equal(t, graph.NodeTypeImage, node.NodeType)
				require.Nil(t, node.RefID)
				require.NotNil(t, node.Config.Draft)
				require.NotNil(t, node.Config.Draft.Composer)
				body, err := node.Config.Draft.Composer.Compile()
				require.NoError(t, err)
				require.Equal(t, []string{"头肩与等高三视图", "无人雨夜空镜", "单件，箱体与金属搭扣"}[index-3], body.Prompt)
				values := node.Config.Editor.Parameters.Values
				require.Contains(t, string(values["assetEvidence"]), "原文中")
				if index < 5 {
					require.JSONEq(t, `"16:9"`, string(values["assetRatio"]))
					require.NotContains(t, string(values["drama"]), "episodes")
				} else {
					require.NotEmpty(t, values["assetRatio"])
				}
				require.JSONEq(t, `"`+saved.EntryID.String()+`"`, string(values["libraryEntryId"]))
			}
		}
		require.True(t, found, "missing node for %s", c.Kind)
	}
	untouched, err := canvas.Get(ctx, actor, second.ID)
	require.NoError(t, err)
	require.Empty(t, untouched.Nodes)
}
