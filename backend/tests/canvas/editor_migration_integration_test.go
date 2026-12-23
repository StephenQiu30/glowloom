package canvas_test

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"

	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

func TestOfflineEditorMigrationOpensEditsAndRestoresCanvas(t *testing.T) {
	name := os.Getenv("GLOWLOOM_TEST_CANVAS_EDITOR_MIGRATION_DB")
	if !strings.HasPrefix(name, "canvas_editor_migration_") {
		t.Skip("dedicated editor migration fixture database required")
	}
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	var databaseName string
	if err := db.Raw("SELECT current_database()").Scan(&databaseName).Error; err != nil || databaseName != name {
		t.Fatal("incorrect fixture database", err)
	}
	var count int64
	if err := db.Raw("SELECT count(*) FROM canvas.document").Scan(&count).Error; err != nil || count != 0 {
		t.Fatal("fixture database must start empty", err)
	}
	ctx := t.Context()
	actor, project := seedCanvasActor(t, db)
	store := canvasStore(db)
	doc, err := canvas.NewService(store).Create(ctx, actor, project, uuid.NewString(), canvas.CreateInput{Name: "存量画布迁移"})
	if err != nil {
		t.Fatal(err)
	}
	text, director, timeline := resourceNode("text"), directorNode(), timelineNode()
	text.Width, text.Height, text.Config.Text = nil, nil, ptr("历史版本正文")
	director.Config.Director.Mode = "static"
	director.Config.Director.Objects[0].Keyframes = []domain.DirectorKeyframe{{
		ID: uuid.New(), Time: 1, Transform: director.Config.Director.Objects[0].Transform,
	}}
	if _, err = canvasfixture.NewLegacySeeder(db, store).Submit(ctx, actor, doc.ID, uuid.NewString(), canvasfixture.EditInput{ClientID: canvasfixture.ClientID, OperationVersion: 1, BaseRevision: 1, Operations: canvasfixture.Nodes([]domain.Node{text, director, timeline})}); err != nil {
		t.Fatal(err)
	}
	// Seed immediately after the pre-upgrade write boundary so the fixture
	// represents the old storage format even when new writes persist defaults.
	if err := db.Exec(`UPDATE canvas.node SET width=CASE WHEN id=? THEN 500 ELSE NULL END,height=NULL WHERE document_id=?`, director.ID, doc.ID).Error; err != nil {
		t.Fatal(err)
	}
	runtime := canvasfixture.RuntimeClient(t)
	service := canvas.NewYjsService(store, runtime)
	original, err := service.Initialize(ctx, actor, doc.ID, 2)
	if err != nil {
		t.Fatal(err)
	}
	versions, err := service.Versions(ctx, actor, doc.ID, 0)
	if err != nil || len(versions) != 1 {
		t.Fatal(versions, err)
	}
	draftBody, err := json.Marshal(director.Config.Director)
	if err != nil {
		t.Fatal(err)
	}
	draft := canvas.DirectorRecovery{Revision: 1, BaseFingerprint: strings.Repeat("a", 64)}
	if err := db.Exec(`INSERT INTO canvas.director_recovery(actor_id,document_id,node_id,revision,epoch,base_fingerprint,director)
VALUES(?,?,?,?,?,?,?::jsonb)`, actor.ID, doc.ID, director.ID, draft.Revision, original.Epoch, draft.BaseFingerprint, string(draftBody)).Error; err != nil {
		t.Fatal(err)
	}
	// A failure at the end of conversion rolls back nodes, history and the
	// checkpoint prepared earlier in the same transaction.
	if err := db.Exec(`UPDATE canvas.director_recovery SET director='{"version":1}'::jsonb WHERE document_id=?`, doc.ID).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := pgcanvas.MigrateEditorData(ctx, db, runtime, true); err == nil {
		t.Fatal("invalid draft must block the migration")
	}
	failed, err := service.Load(ctx, actor, doc.ID)
	if err != nil || failed.Epoch != original.Epoch || failed.CheckpointID != original.CheckpointID {
		t.Fatal("failed migration changed the durable head", err)
	}
	if err := db.Exec(`UPDATE canvas.director_recovery SET director=?::jsonb WHERE document_id=?`, string(draftBody), doc.ID).Error; err != nil {
		t.Fatal(err)
	}
	dry, err := pgcanvas.MigrateEditorData(ctx, db, runtime, false)
	if err != nil || dry.Nodes != 3 || dry.Versions != 1 || dry.Checkpoints != 1 || dry.RecoveryDrafts != 1 {
		t.Fatal(dry, err)
	}
	before, err := service.Load(ctx, actor, doc.ID)
	if err != nil || before.Epoch != original.Epoch || before.CheckpointID != original.CheckpointID {
		t.Fatal("dry run changed the durable head", err)
	}
	applied, err := pgcanvas.MigrateEditorData(ctx, db, runtime, true)
	if err != nil || applied != dry {
		t.Fatal(applied, err)
	}
	again, err := pgcanvas.MigrateEditorData(ctx, db, runtime, true)
	if err != nil || again != (pgcanvas.EditorMigrationCounts{}) {
		t.Fatal("migration is not idempotent", again, err)
	}

	// Open with a fresh service instance, edit against the migrated binary
	// checkpoint, and restore the original version by its existing ID.
	service = canvas.NewYjsService(store, runtime)
	current, err := service.Load(ctx, actor, doc.ID)
	if err != nil || current.Epoch == original.Epoch || current.Document.Revision != original.Document.Revision {
		t.Fatal("open migrated canvas", err)
	}
	unchanged, err := service.Version(ctx, actor, doc.ID, versions[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	assertMigration := func(graph canvas.DocumentDTO, body string) {
		t.Helper()
		for _, node := range graph.Nodes {
			if node.Width == nil || node.Height == nil {
				t.Fatalf("missing dimensions for %s", node.ID)
			}
			if node.ID == text.ID {
				var actual string
				if node.Config.Text != nil {
					actual = *node.Config.Text
				} else {
					var rich struct {
						Content struct {
							Content []struct {
								Content []struct{ Text string }
							}
						}
					}
					if err := json.Unmarshal(node.Config.RichText, &rich); err != nil {
						t.Fatal(err)
					}
					for _, paragraph := range rich.Content.Content {
						for _, part := range paragraph.Content {
							actual += part.Text
						}
					}
				}
				if *node.Width != 320 || *node.Height != 320 || actual != body {
					t.Fatalf("text or footprint: got %q %gx%g, want %q 320x320", actual, *node.Width, *node.Height, body)
				}
			}
			if node.ID == timeline.ID && (*node.Width != 640 || *node.Height != 360) {
				t.Fatal("old timeline footprint changed")
			}
			if node.ID == director.ID {
				if *node.Width != 500 || *node.Height != 320 {
					t.Fatal("migration did not preserve the provided director width")
				}
				config := node.Config.Director
				if config == nil || config.Version != 2 || config.ID != director.Config.Director.ID ||
					len(config.Workspaces.Static.Objects[0].Keyframes) != 0 || len(config.Workspaces.Dynamic.Objects[0].Keyframes) != 1 {
					t.Fatal("director identity, pose or motion changed", config)
				}
			}
		}
	}
	assertMigration(current.Document, "历史版本正文")
	assertMigration(unchanged, "历史版本正文")
	recovered, err := canvas.NewService(store).ReadDirectorRecovery(ctx, actor, doc.ID, director.ID)
	if err != nil || recovered.Draft == nil || recovered.Draft.Director.Version != 2 ||
		recovered.Draft.Revision != draft.Revision || recovered.Draft.BaseFingerprint != draft.BaseFingerprint || recovered.Draft.Epoch != original.Epoch {
		t.Fatal("private recovery draft changed ancestry or was lost", err)
	}
	accepted, err := service.Submit(ctx, actor, doc.ID, yjsEdit(t, current, text.ID, "迁移后编辑", false))
	if err != nil || accepted.Status != canvas.YjsReceiptStatusAccepted {
		t.Fatal("edit migrated canvas", accepted, err)
	}
	edited, err := service.Load(ctx, actor, doc.ID)
	if err != nil {
		t.Fatal(err)
	}
	assertMigration(edited.Document, "历迁移后编辑史版本正文")
	restore, err := service.RestoreVersion(ctx, actor, doc.ID, canvas.YjsRestore{ID: uuid.New(), SessionID: canvasfixture.ClientID, VersionID: versions[0].ID, Epoch: current.Epoch, CommitSeq: accepted.CommitSeq})
	if err != nil || restore.Epoch == current.Epoch {
		t.Fatal("restore migrated history", restore, err)
	}
	restored, err := service.Load(ctx, actor, doc.ID)
	if err != nil {
		t.Fatal(err)
	}
	assertMigration(restored.Document, "历史版本正文")
}
