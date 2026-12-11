package workspace_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	"go.opentelemetry.io/otel/trace/noop"

	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func TestM1BlankProjectOwnsInitialCanvasAndReceipt(t *testing.T) {
	ctx, database := workspaceMigrationDB(t)
	orgID := insertWorkspaceOrganization(ctx, t, database)
	actor := insertWorkspaceActor(ctx, t, database, orgID)
	other := insertWorkspaceActor(ctx, t, database, orgID)
	// Legacy rows without a known owner must remain hidden, never reassigned.
	if err := database.Exec(`INSERT INTO workspace.project(id,org_id,name,aspect_ratio,style_type) VALUES(?,?,'Unassigned legacy','16:9','realistic')`, uuid.New(), actor.OrgID).Error; err != nil {
		t.Fatal(err)
	}
	runtimeURL, err := url.Parse(os.Getenv("GLOWLOOM_TEST_WORKSPACE_DB_DSN"))
	if err != nil {
		t.Fatal(err)
	}
	query := runtimeURL.Query()
	query.Set("options", "-c role=glowloom_app")
	runtimeURL.RawQuery = query.Encode()
	conn, err := db.Open(ctx, runtimeURL.String(), noop.NewTracerProvider())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	database = conn.DB
	var role string
	if err := database.Raw(`SELECT current_user`).Scan(&role).Error; err != nil || role != "glowloom_app" {
		t.Fatal("runtime role", err)
	}
	router := projectHTTPRouter(database, actor)
	key := uuid.NewString()
	body := []byte(`{"name":"M1 blank","aspect_ratio":"1:1","style_key":"film"}`)
	first := projectHTTPRequest(ctx, router, http.MethodPost, "/api/projects", key, body)
	if first.Code != 201 {
		t.Fatalf("create blank: %d %s", first.Code, first.Body.String())
	}
	var receipt struct {
		ID       uuid.UUID `json:"id"`
		CanvasID uuid.UUID `json:"canvas_id"`
		StyleKey string    `json:"style_key"`
	}
	if err := json.Unmarshal(first.Body.Bytes(), &receipt); err != nil || receipt.ID == uuid.Nil || receipt.CanvasID == uuid.Nil || receipt.StyleKey != "film" {
		t.Fatal("invalid blank project receipt", err)
	}
	store := workspaceStore(database)
	project, err := store.FindProject(ctx, actor, receipt.ID)
	if err != nil || project.AspectRatio != "1:1" {
		t.Fatal("read real project", err)
	}
	snapshot, err := store.ReadProjectSnapshot(ctx, actor, receipt.ID)
	if err != nil || snapshot.Project.OwnerID != actor.ID || snapshot.Project.CanvasID != receipt.CanvasID || snapshot.Project.StyleKey == nil || *snapshot.Project.StyleKey != "film" {
		t.Fatal("detail context", err)
	}
	if _, err := store.ReadProjectSnapshot(ctx, other, receipt.ID); !errors.Is(err, pgworkspace.ErrProjectNotFound) {
		t.Fatal("detail disclosed to other creator", err)
	}
	if err := store.RequireOwnedProject(ctx, other, receipt.ID); !errors.Is(err, pgworkspace.ErrProjectNotFound) {
		t.Fatal("project route guard", err)
	}
	canvas := canvasapp.NewService(workspaceCanvasStore(database, nil))
	document, err := canvas.Get(ctx, actor, receipt.CanvasID)
	if err != nil || document.ProjectID != receipt.ID || len(document.Nodes) != 0 || len(document.Edges) != 0 || document.Revision != 1 {
		t.Fatal("read initial blank canvas", err)
	}
	if _, err := store.FindProject(ctx, other, receipt.ID); !errors.Is(err, pgworkspace.ErrProjectNotFound) {
		t.Fatal("same-organization project disclosed", err)
	}
	if _, err := canvas.Get(ctx, other, receipt.CanvasID); err == nil {
		t.Fatal("same-organization canvas disclosed")
	}
	page, err := workspaceapp.NewListProjectsQuery(store).Execute(ctx, other, workspaceapp.ListProjectsInput{Limit: 50})
	if err != nil || len(page.Projects) != 0 {
		t.Fatal("another creator sees owner's list", err)
	}
	ownerPage, err := workspaceapp.NewListProjectsQuery(store).Execute(ctx, actor, workspaceapp.ListProjectsInput{Limit: 50})
	if err != nil || len(ownerPage.Projects) != 1 || ownerPage.Projects[0].ID != receipt.ID {
		t.Fatal("legacy project assigned or owner list incomplete", err)
	}
	second := projectHTTPRequest(ctx, router, http.MethodPost, "/api/projects", key, body)
	if second.Code != 201 || second.Body.String() != first.Body.String() {
		t.Fatal("lost receipt retry changed identity")
	}
	conflict := projectHTTPRequest(ctx, router, http.MethodPost, "/api/projects", key, []byte(`{"name":"different","aspect_ratio":"1:1"}`))
	if conflict.Code != 409 {
		t.Fatalf("changed payload reused key: %d", conflict.Code)
	}
	var count int64
	if err := database.Raw(`SELECT count(*) FROM canvas.document WHERE project_id=?`, receipt.ID).Scan(&count).Error; err != nil || count != 1 {
		t.Fatal("duplicate or missing initial canvas", err)
	}
	var audit struct{ StyleKey string }
	if err := database.Raw(`SELECT payload->'data'->'after'->>'style_key' AS style_key FROM infra.outbox WHERE partition_key=? AND topic='glowloom.audit.recorded'`, receipt.ID.String()).Scan(&audit).Error; err != nil || audit.StyleKey != "film" {
		t.Fatal("creation audit omitted selected style", err)
	}
}

func TestM1BlankProjectRatiosAndCrossProjectCanvasRecovery(t *testing.T) {
	ctx, database := workspaceMigrationDB(t)
	actor := insertWorkspaceActor(ctx, t, database, insertWorkspaceOrganization(ctx, t, database))
	router := projectHTTPRouter(database, actor)
	var projects []struct {
		ID       uuid.UUID `json:"id"`
		CanvasID uuid.UUID `json:"canvas_id"`
	}
	var creationKeys []uuid.UUID
	for _, ratio := range []string{"9:16", "16:9", "1:1", "3:4", "4:3", "21:9"} {
		key := uuid.New()
		creationKeys = append(creationKeys, key)
		response := projectHTTPRequest(ctx, router, http.MethodPost, "/api/projects", key.String(), []byte(fmt.Sprintf(`{"name":"Ratio %s","aspect_ratio":"%s"}`, ratio, ratio)))
		if response.Code != 201 {
			t.Fatalf("ratio %s: %d %s", ratio, response.Code, response.Body.String())
		}
		var project struct {
			ID       uuid.UUID `json:"id"`
			CanvasID uuid.UUID `json:"canvas_id"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &project); err != nil || project.CanvasID == uuid.Nil {
			t.Fatal("ratio receipt", err)
		}
		projects = append(projects, project)
	}
	store := workspaceStore(database).WithCreationCanvasCheck(func(ctx context.Context, projectID, scopeID, canvasID uuid.UUID) (bool, error) {
		var matches int64
		err := database.WithContext(ctx).Table("canvas.document").
			Where("id = ? AND project_id = ? AND NOT is_delete", canvasID, projectID).
			Count(&matches).Error
		return matches == 1 && scopeID == actor.ScopeID, err
	})
	recovery := workspaceapp.NewProjectCreationRecoveryQuery(store)
	before, err := recovery.Resolve(ctx, actor, creationKeys[0])
	if err != nil || before.CanvasID == nil || *before.CanvasID != projects[0].CanvasID {
		t.Fatalf("recover project canvas: %+v, %v", before, err)
	}
	// Model inconsistent persisted state across the Workspace and Canvas databases.
	if err := database.Table("workspace.project").Where("id = ?", projects[0].ID).
		Update("initial_canvas_id", projects[1].CanvasID).Error; err != nil {
		t.Fatal("set cross-project fixture binding", err)
	}
	if result, err := recovery.Resolve(ctx, actor, creationKeys[0]); !errors.Is(err, workspaceapp.ErrMainCanvasUnavailable) || result.CanvasID != nil {
		t.Fatalf("recovery disclosed a foreign canvas: %+v, %v", result, err)
	}
	response := projectHTTPRequest(ctx, router, http.MethodPost, "/api/projects", uuid.NewString(), []byte(fmt.Sprintf(`{"name":"Injected owner","aspect_ratio":"1:1","owner_id":"%s"}`, uuid.New())))
	if response.Code != 422 {
		t.Fatalf("owner injection: %d", response.Code)
	}
	retiredKey := uuid.New()
	legacyID := uuid.New()
	if err := database.Exec(`INSERT INTO workspace.project(id,org_id,name,aspect_ratio,style_type) VALUES(?,?,'Unassigned old request','16:9','realistic')`, legacyID, actor.OrgID).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec(`INSERT INTO workspace.project_creation_receipt(actor_id,idem_key,request_hash,project_id,response_body) VALUES(?,?,?,?,?::jsonb)`, actor.ID, retiredKey, strings.Repeat("a", 64), legacyID, fmt.Sprintf(`{"ID":"%s","OrgID":"%s"}`, legacyID, actor.OrgID)).Error; err != nil {
		t.Fatal(err)
	}
	retired := projectHTTPRequest(ctx, router, http.MethodPost, "/api/projects", retiredKey.String(), []byte(`{"name":"Retired request","aspect_ratio":"16:9"}`))
	if retired.Code != 409 || countProjectsNamed(ctx, t, database, actor.OrgID, "Retired request") != 0 {
		t.Fatalf("retired request created duplicate: %d", retired.Code)
	}
}
