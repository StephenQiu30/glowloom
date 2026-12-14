package canvas_test

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/tests/routerfixture"

	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"

	"github.com/google/uuid"
	"gorm.io/gorm"

	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestCanvasAssetCreationAllocatesActualPrimaryAndTemplatesWithoutGeneration(t *testing.T) {
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, fixtureProject := seedCanvasActor(t, db)
	// Remove only this disposable fixture's otherwise-empty seed project:
	// the public asset entry must work before the actor has any projects.
	if err := db.Exec(`DELETE FROM workspace.project WHERE id=? AND owner_id=?`, fixtureProject, actor.ID).Error; err != nil {
		t.Fatal(err)
	}
	creator := application.NewAssetCreator(pgcanvas.NewAssetCreationStore(db, routerfixture.AssetCreationAuthority))
	for _, input := range []application.AssetCreationInput{{}, {Kind: "short_drama"}, {TemplateKey: "director-stage-v1"}} {
		key := uuid.New()
		created, err := creator.Create(t.Context(), actor, key, input)
		if err != nil || created.ID == uuid.Nil || created.ProjectID == uuid.Nil || created.IsTemplate || created.Revision != 1 || created.ProjectRevision != 1 {
			t.Fatal(created, err)
		}
		doc, err := application.NewService(canvasStore(db)).Get(t.Context(), actor, created.ID)
		if err != nil || doc.ID != created.ID || doc.ProjectID != created.ProjectID || doc.Name != created.Name || application.Snapshot(doc).Kind != created.Kind || doc.Revision != 1 {
			t.Fatal(doc, created, err)
		}
		want := 0
		if input.TemplateKey == "director-stage-v1" {
			want = 1
		}
		if len(doc.Nodes) != want || len(doc.Edges) != 0 {
			t.Fatal("template graph not persisted", doc)
		}
		var facts struct {
			CanvasID    uuid.UUID
			LimitMicros int64
			Actor       uuid.UUID
			Scope       uuid.UUID
		}
		if err := db.Raw(`SELECT p.initial_canvas_id AS canvas_id,b.limit_micros,p.owner_id AS actor,p.owner_scope_id AS scope FROM workspace.project p JOIN billing.budget b ON b.project_id=p.id WHERE p.id=?`, created.ProjectID).Scan(&facts).Error; err != nil || facts.CanvasID != created.ID || facts.LimitMicros != billingdomain.UncappedBudgetMicros || facts.Actor != actor.ID || facts.Scope != actor.ScopeID {
			t.Fatal("workspace creation invariants lost", facts, err)
		}
		var executions int64
		if err := db.Raw(`SELECT count(*) FROM operation.operation WHERE project_id=?`, created.ProjectID).Scan(&executions).Error; err != nil || executions != 0 {
			t.Fatal("template ran generation", executions, err)
		}
		replayed, err := creator.Create(t.Context(), actor, key, input)
		if err != nil || !reflect.DeepEqual(created, replayed) {
			t.Fatal("same creation key duplicated project", created, replayed, err)
		}
		if err := db.Exec(`UPDATE infra.idempotency_record SET expires_at=now()-interval '1 hour' WHERE actor_id=? AND idem_key=?`, actor.ID, key.String()).Error; err != nil {
			t.Fatal(err)
		}
		replayed, err = creator.Create(t.Context(), actor, key, input)
		if err != nil || !reflect.DeepEqual(created, replayed) {
			t.Fatal("creation cache expiry lost durable object", replayed, err)
		}
		changed := input
		changed.Name = "改请求"
		if _, err := creator.Create(t.Context(), actor, key, changed); !errors.Is(err, application.ErrIdempotencyConflict) {
			t.Fatal("expired key accepted different creation", err)
		}
		changedKind := application.AssetCreationInput{Kind: "short_drama", Name: created.Name}
		if created.Kind == "short_drama" {
			changedKind.Kind = "canvas"
		}
		if _, err := creator.Create(t.Context(), actor, key, changedKind); !errors.Is(err, application.ErrIdempotencyConflict) {
			t.Fatal("expired key changed classification", err)
		}
		changedTemplate := input
		changedTemplate.Name = created.Name
		switch {
		case changedTemplate.TemplateKey != "":
			changedTemplate.TemplateKey = ""
		case created.Kind == "short_drama":
			changedTemplate.TemplateKey = "storyboard-three-shots-v1"
		default:
			changedTemplate.TemplateKey = "text-to-image-v1"
		}
		if _, err := creator.Create(t.Context(), actor, key, changedTemplate); !errors.Is(err, application.ErrIdempotencyConflict) {
			t.Fatal("expired key changed template", err)
		}
		if input.TemplateKey != "" {
			runtime := canvasfixture.RuntimeClient(t)
			state, err := application.NewYjsService(canvasStore(db), runtime).Initialize(t.Context(), actor, created.ID, 1)
			if err != nil || len(state.State) == 0 || len(state.Document.Nodes) != want {
				t.Fatal("template cannot open current editor", state, err)
			}
		}
	}
}

type failAssetCreation struct {
	application.AssetCreationAccess
	err error
}

func (a failAssetCreation) CreateAssetProject(ctx context.Context, actor identity.Principal, key uuid.UUID, name string) (application.AssetProject, error) {
	project, err := a.AssetCreationAccess.CreateAssetProject(ctx, actor, key, name)
	if err != nil {
		return project, err
	}
	return project, a.err
}
func TestCanvasAssetCreationRollsBackProjectBudgetAuditAndReceipts(t *testing.T) {
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, _ := seedCanvasActor(t, db)
	var before int64
	if err := db.Raw(`SELECT count(*) FROM workspace.project WHERE owner_id=?`, actor.ID).Scan(&before).Error; err != nil {
		t.Fatal(err)
	}
	failed := errors.New("owned fixture post-creation failure")
	creator := application.NewAssetCreator(pgcanvas.NewAssetCreationStore(db, func(tx *gorm.DB) application.AssetCreationAccess {
		return failAssetCreation{AssetCreationAccess: routerfixture.AssetCreationAuthority(tx), err: failed}
	}))
	key := uuid.New()
	if _, err := creator.Create(t.Context(), actor, key, application.AssetCreationInput{TemplateKey: "director-stage-v1"}); !errors.Is(err, failed) {
		t.Fatal(err)
	}
	var after int64
	if err := db.Raw(`SELECT count(*) FROM workspace.project WHERE owner_id=?`, actor.ID).Scan(&after).Error; err != nil || after != before {
		t.Fatal("failed seed retained project", before, after, err)
	}
	for _, query := range []string{
		`SELECT count(*) FROM workspace.project_creation_receipt WHERE actor_id=?`,
		`SELECT count(*) FROM canvas.asset_creation_receipt WHERE actor_id=?`,
		`SELECT count(*) FROM infra.idempotency_record WHERE actor_id=?`,
		`SELECT count(*) FROM infra.outbox WHERE payload#>>'{actor,id}'=?`,
	} {
		if err := db.Raw(query, actor.ID.String()).Scan(&after).Error; err != nil || after != 0 {
			t.Fatal("failed creation retained audit/receipt", query, after, err)
		}
	}
	if err := db.Raw(`SELECT count(*) FROM billing.budget b LEFT JOIN workspace.project p ON p.id=b.project_id WHERE p.id IS NULL`).Scan(&after).Error; err != nil || after != 0 {
		t.Fatal("orphan budget retained", after, err)
	}
}

func TestCanvasAssetCreationConcurrentRetryAndRevokedSession(t *testing.T) {
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, _ := seedCanvasActor(t, db)
	creator := application.NewAssetCreator(pgcanvas.NewAssetCreationStore(db, routerfixture.AssetCreationAuthority))
	key := uuid.New()
	input := application.AssetCreationInput{TemplateKey: "director-stage-v1"}
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	type result struct {
		created application.CreatedAssetCanvas
		err     error
	}
	done := make(chan result, 2)
	var workers sync.WaitGroup
	for range 2 {
		workers.Go(func() { created, err := creator.Create(ctx, actor, key, input); done <- result{created, err} })
	}
	workers.Wait()
	close(done)
	var first application.CreatedAssetCanvas
	for result := range done {
		if result.err != nil {
			t.Fatal(result.err)
		}
		if first.ID == uuid.Nil {
			first = result.created
		} else if !reflect.DeepEqual(first, result.created) {
			t.Fatal("concurrent retry created a second object", first, result.created)
		}
	}
	if err := db.Exec(`UPDATE identity.user_session SET revoked_at=now() WHERE id=?`, actor.SessionID).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := creator.Create(t.Context(), actor, key, input); err == nil {
		t.Fatal("revoked session replayed private creation")
	}
}

func TestCanvasAssetCreationReceiptFailureRollsBackSeedGraph(t *testing.T) {
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, _ := seedCanvasActor(t, db)
	ddl := fmt.Sprintf(`CREATE FUNCTION canvas.asset_creation_receipt_fixture_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.actor_id='%s'::uuid THEN RAISE EXCEPTION 'owned fixture receipt failure'; END IF; RETURN NEW; END $$`, actor.ID.String())
	if err := db.Exec(ddl).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`CREATE TRIGGER asset_creation_receipt_fixture_failure BEFORE INSERT ON canvas.asset_creation_receipt FOR EACH ROW EXECUTE FUNCTION canvas.asset_creation_receipt_fixture_failure()`).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := db.Exec(`DROP TRIGGER asset_creation_receipt_fixture_failure ON canvas.asset_creation_receipt`).Error; err != nil {
			t.Error(err)
		}
		if err := db.Exec(`DROP FUNCTION canvas.asset_creation_receipt_fixture_failure()`).Error; err != nil {
			t.Error(err)
		}
	})
	creator := application.NewAssetCreator(pgcanvas.NewAssetCreationStore(db, routerfixture.AssetCreationAuthority))
	if _, err := creator.Create(t.Context(), actor, uuid.New(), application.AssetCreationInput{TemplateKey: "director-stage-v1"}); err == nil {
		t.Fatal("receipt failure claimed successful template creation")
	}
	var count int64
	if err := db.Raw(`SELECT count(*) FROM workspace.project WHERE owner_id=?`, actor.ID).Scan(&count).Error; err != nil || count != 1 {
		t.Fatal("template receipt failure retained new project", count, err)
	}
	for _, query := range []string{`SELECT count(*) FROM canvas.document d JOIN workspace.project p ON p.id=d.project_id WHERE p.owner_id=?`, `SELECT count(*) FROM billing.budget b JOIN workspace.project p ON p.id=b.project_id WHERE p.owner_id=?`, `SELECT count(*) FROM workspace.project_creation_receipt WHERE actor_id=?`, `SELECT count(*) FROM canvas.asset_creation_receipt WHERE actor_id=?`, `SELECT count(*) FROM infra.idempotency_record WHERE actor_id=?`, `SELECT count(*) FROM infra.outbox WHERE payload#>>'{actor,id}'=?`} {
		if err := db.Raw(query, actor.ID.String()).Scan(&count).Error; err != nil || count != 0 {
			t.Fatal("failed graph receipt retained project/graph/budget/audit/receipt", query, count, err)
		}
	}
}

func TestCanvasAssetCreationPersistsDirectorTemplateIdempotently(t *testing.T) {
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, _ := seedCanvasActor(t, db)
	creator := application.NewAssetCreator(pgcanvas.NewAssetCreationStore(db, routerfixture.AssetCreationAuthority))
	key := uuid.New()
	input := application.AssetCreationInput{TemplateKey: "director-stage-v1"}
	created, err := creator.Create(t.Context(), actor, key, input)
	if err != nil || created.Name != "3D导演台" || created.IsTemplate || created.TemplateKey != input.TemplateKey {
		t.Fatal(created, err)
	}
	replayed, err := creator.Create(t.Context(), actor, key, input)
	if err != nil || !reflect.DeepEqual(created, replayed) {
		t.Fatal("same creation key duplicated director project", created, replayed, err)
	}
	doc, err := application.NewService(canvasStore(db)).Get(t.Context(), actor, created.ID)
	if err != nil || doc.ProjectID != created.ProjectID || len(doc.Nodes) != 1 || len(doc.Edges) != 0 {
		t.Fatal("director template graph was not persisted", doc, err)
	}
	node := doc.Nodes[0]
	if node.NodeType != "director" || node.Config.Director == nil || node.LastOperationID != nil || node.RefID != nil {
		t.Fatal("missing editable director node", node)
	}
	var executions int64
	if err := db.Raw("SELECT count(*) FROM operation.operation WHERE project_id = ?", created.ProjectID).Scan(&executions).Error; err != nil || executions != 0 {
		t.Fatal("director template started generation", executions, err)
	}
}

func TestStudioBriefAtomicReplay(t *testing.T) {
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, _ := seedCanvasActor(t, db)
	creator := application.NewAssetCreator(pgcanvas.NewAssetCreationStore(db, routerfixture.AssetCreationAuthority))
	key := uuid.New()
	input := application.AssetCreationInput{Kind: "short_drama", Studio: &application.StudioBrief{Mode: "create", Text: "第1集\n海边", Episodes: 2}}
	got, err := creator.Create(t.Context(), actor, key, input)
	if err != nil || got.StudioDraftID == nil {
		t.Fatalf("create: %v %v", got, err)
	}
	replay, err := creator.Create(t.Context(), actor, key, input)
	if err != nil || !reflect.DeepEqual(replay, got) {
		t.Fatalf("replay: %v %v", replay, err)
	}
	var count int
	if err := db.Raw(`SELECT count(*) FROM workspace.prompt_draft d JOIN workspace.project p ON p.id=d.project_id JOIN canvas.document c ON c.id=p.initial_canvas_id AND c.project_id=p.id WHERE d.actor_id=? AND d.project_id=? AND d.id=? AND c.id=? AND c.kind='short_drama' AND d.draft->'document'->'content'->1->'content'->0->>'text'='海边'`, actor.ID, got.ProjectID, *got.StudioDraftID, got.ID).Scan(&count).Error; err != nil || count != 1 {
		t.Fatalf("draft: %d %v", count, err)
	}
	other, _ := seedCanvasActor(t, db)
	drafts := promptwire.ProvideDraftStore(db, nil)
	if _, err := drafts.ReadDraft(t.Context(), promptwire.ActorFromPrincipal(other), got.ProjectID, *got.StudioDraftID); err == nil {
		t.Fatal("cross-owner draft read")
	}
	if _, err := drafts.ReadDraft(t.Context(), promptwire.ActorFromPrincipal(actor), got.ProjectID, *got.StudioDraftID); err != nil {
		t.Fatalf("owner recovery: %v", err)
	}
	input.Studio.Text = "改稿"
	if _, err = creator.Create(t.Context(), actor, key, input); !errors.Is(err, application.ErrIdempotencyConflict) {
		t.Fatalf("conflict: %v", err)
	}
	input.Studio = &application.StudioBrief{Mode: "upload", Text: strings.Repeat("剧", 100000)}
	if _, err = creator.Create(t.Context(), actor, uuid.New(), input); err != nil {
		t.Fatalf("long script: %v", err)
	}
	input.Studio.Text += "多"
	if _, err = creator.Create(t.Context(), actor, uuid.New(), input); err == nil {
		t.Fatal("long script limit")
	}
	if err := db.Raw("SELECT count(*) FROM canvas.asset_creation_receipt WHERE actor_id=?", actor.ID).Scan(&count).Error; err != nil || count != 2 {
		t.Fatalf("rollback: %d %v", count, err)
	}
	input.Kind = "canvas"
	if _, err = creator.Create(t.Context(), actor, uuid.New(), input); err == nil {
		t.Fatal("accepted studio input on ordinary canvas")
	}
}
