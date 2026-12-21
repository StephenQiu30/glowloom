package agentbusiness_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"

	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

func realCanvasBoundary(t *testing.T, runtimes ...canvas.YjsCommandRuntime) (*gorm.DB, *agentwire.Boundary, *gin.Engine, identity.Principal, domain.Grant) {
	t.Helper()
	dsn := os.Getenv("GLOWLOOM_TEST_AGENT_CANVAS_DB_DSN")
	if dsn == "" {
		t.Skip("full isolated migrated PostgreSQL required: GLOWLOOM_TEST_AGENT_CANVAS_DB_DSN")
	}
	parsed, err := url.Parse(dsn)
	if err != nil || !strings.HasSuffix(parsed.Path, "_test") || parsed.Hostname() != "127.0.0.1" {
		t.Fatal("isolated loopback *_test database required")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	actor, project := agentfixture.CreationProject(t, db)
	var runtime canvas.YjsCommandRuntime = canvasfixture.RuntimeClient(t)
	if len(runtimes) > 0 {
		runtime = runtimes[0]
	}
	runtimeDB := agentfixture.BusinessDatabase(t, parsed)
	b := agentwire.NewBoundary(runtimeDB, nil).WithCanvasRuntime(runtime)
	admission := domain.Admission{RootRunID: uuid.New(), SessionID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(), ContentHash: domain.Hash([]byte(`{"goal":"actual canvas"}`)), Scope: domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project}, BudgetMicros: 100 * creditMicros}
	if err = b.Store.AdmitRun(t.Context(), admission); err != nil {
		t.Fatal(err)
	}
	grant, err := b.Store.RegisterGrant(t.Context(), domain.GrantRequest{RootRunID: admission.RootRunID, SubmissionID: admission.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
	if err != nil {
		t.Fatal(err)
	}
	gin.SetMode(gin.TestMode)
	router := gin.New()
	b.BusinessHandler(businessToken).Register(router)
	return db, b, router, actor, grant
}

func TestPersonalConversationCanvasIsStableAndPrivate(t *testing.T) {
	db, boundary, _, actor, grant := realCanvasBoundary(t, nil)
	project, request := grant.Scope.ProjectID, uuid.New()
	first, err := boundary.CreatePersonalCanvas(t.Context(), actor, project, request, "分镜草稿")
	if err != nil || first == nil {
		t.Fatal("create private canvas", first, err)
	}
	replayed, err := boundary.CreatePersonalCanvas(t.Context(), actor, project, request, "分镜草稿")
	if err != nil || replayed == nil || *replayed != *first {
		t.Fatal("same request changed the canvas", first, replayed, err)
	}
	var count int64
	if err := db.Raw(`SELECT count(*) FROM canvas.document WHERE project_id=? AND name='分镜草稿'`, project).Scan(&count).Error; err != nil || count != 1 {
		t.Fatal("private canvas was duplicated", count, err)
	}
	other, _ := agentfixture.CreationProject(t, db)
	if err := boundary.CheckCanvas(t.Context(), other, project, *first); err == nil {
		t.Fatal("personal canvas was readable outside its owner's scope")
	}
	if existing, err := boundary.CreatePersonalCanvas(t.Context(), other, project, uuid.New(), "越权"); err == nil || existing != nil {
		t.Fatal("canvas was admitted outside its owner's project", existing, err)
	}
}
func TestTeamConversationCanvasKeepsPayerAndPrivateTitle(t *testing.T) {
	db, boundary, _, actor, _ := realCanvasBoundary(t, nil)
	other, _ := agentfixture.CreationProject(t, db)
	team, scope, project := uuid.New(), uuid.New(), uuid.New()
	privateScope := actor.ScopeID
	require.NoError(t, db.Exec(`UPDATE identity."user" SET email_verified_at=now() WHERE id IN (?,?)`, actor.ID, other.ID).Error)
	require.NoError(t, db.Exec(`INSERT INTO workspace.team(id,name,created_by) VALUES(?,'Team Canvas',?)`, team, actor.ID).Error)
	require.NoError(t, db.Exec(`INSERT INTO workspace.creation_scope(id,kind,team_id,physical_scope_id) VALUES(?,'team',?,?)`, scope, team, actor.OrgID).Error)
	require.NoError(t, db.Exec(`INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,'team_owner','active',now(),'created'),(?,?,'member','active',now(),'invited')`, team, actor.ID, team, other.ID).Error)
	require.NoError(t, db.Exec(`INSERT INTO workspace.project(id,org_id,owner_id,owner_scope_id,name,aspect_ratio,style_type) VALUES(?,?,?,?,'Shared canvas','16:9','realistic')`, project, actor.OrgID, actor.ID, scope).Error)
	actor.ScopeID = scope
	other.ScopeID, other.OrgID = scope, actor.OrgID
	key := uuid.New()
	first, err := boundary.CreatePersonalCanvas(t.Context(), other, project, key, "私人对话的首句")
	require.NoError(t, err)
	require.NotNil(t, first)
	replayed, err := boundary.CreatePersonalCanvas(t.Context(), other, project, key, "私人对话的首句")
	require.NoError(t, err)
	require.Equal(t, *first, *replayed)
	require.NoError(t, boundary.CheckCanvas(t.Context(), actor, project, *first))
	var name string
	require.NoError(t, db.Raw("SELECT name FROM canvas.document WHERE project_id=? AND id=?", project, *first).Row().Scan(&name))
	require.Equal(t, "对话画布", name)
	actor.ScopeID = privateScope
	require.Error(t, boundary.CheckCanvas(t.Context(), actor, project, *first))
	require.NoError(t, db.Exec("UPDATE workspace.team_member SET role='viewer' WHERE team_id=? AND user_id=?", team, other.ID).Error)
	_, err = boundary.CreatePersonalCanvas(t.Context(), other, project, uuid.New(), "只读")
	require.Error(t, err)
	require.NoError(t, db.Exec("UPDATE workspace.team_member SET status='removed' WHERE team_id=? AND user_id=?", team, other.ID).Error)
	require.Error(t, boundary.CheckCanvas(t.Context(), other, project, *first))
}

func businessToolRequest(t *testing.T, router http.Handler, g domain.Grant, name, callID string, input any) (int, domain.CallReceipt, string) {
	t.Helper()
	raw, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	call := domain.CallInput{Grant: g, Call: domain.CallIdentity{TaskID: "real-pg-task", CallID: callID, CheckpointID: "committed-boundary", Attempt: 1, ContractVersion: "v1", InputHash: domain.Hash(raw)}, Input: raw, MaxMicros: 1_000_000}
	body, err := json.Marshal(call)
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequestWithContext(t.Context(), "POST", "/internal/agent-business/tools/"+name+"/execute", bytes.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+businessToken)
	request.Header.Set("X-Agent-Audience", "agent-business")
	out := httptest.NewRecorder()
	router.ServeHTTP(out, request)
	var receipt domain.CallReceipt
	if out.Code == 200 && json.Unmarshal(out.Body.Bytes(), &receipt) != nil {
		t.Fatal(out.Body.String())
	}
	return out.Code, receipt, out.Body.String()
}
func realDirectorNode() canvasdomain.Node {
	camera, shot := uuid.New(), uuid.New()
	transform := canvasdomain.DirectorTransform{Position: []float64{0, 0, 0}, Rotation: []float64{0, 0, 0}, Scale: []float64{1, 1, 1}}
	return canvasdomain.Node{ID: uuid.New(), Title: "导演镜头", NodeType: "director", NodeAction: "tool", Config: canvasdomain.NodeConfig{Director: &canvasdomain.DirectorConfig{ID: uuid.New(), Version: 1, Title: "雨夜场景", Background: "#ffffff", EnvironmentIntensity: 1, ActiveShotID: shot, Objects: []canvasdomain.DirectorObject{{ID: uuid.New(), Name: "演员", Kind: "actor", BuiltinActor: "mannequin", Transform: transform, Color: "#aaaaaa", Pose: "stand", Visible: true, Keyframes: []canvasdomain.DirectorKeyframe{}}}, Cameras: []canvasdomain.DirectorCamera{{ID: camera, Name: "摄影机", Transform: transform, Target: []float64{0, 1, 0}, FocalLength: 35, FOV: 54, Aperture: 2.8, FocusDistance: 5, Near: .1, Far: 100, Keyframes: []canvasdomain.DirectorKeyframe{}}}, Lights: []canvasdomain.DirectorLight{}, Shots: []canvasdomain.DirectorShot{{ID: shot, Name: "镜头1", CameraID: camera, Duration: 5, FPS: 25, ShotSize: "medium", CameraMove: "static"}}}}}
}
func TestAgentCanvasCommandsRealPostgresYjsReplayConflictAndMediaAdoption(t *testing.T) {
	db, b, router, actor, g := realCanvasBoundary(t)
	status, created, message := businessToolRequest(t, router, g, "canvas_create", "create", map[string]any{"name": "Agent实际创作"})
	if status != 200 {
		t.Fatalf("create status %d %s", status, message)
	}
	var document canvasdomain.Document
	if json.Unmarshal(created.Result, &document) != nil || document.ID == uuid.Nil {
		t.Fatal(string(created.Result))
	}
	text := "雨夜，主角走入街道。"
	story := canvasdomain.Node{ID: uuid.New(), Title: "分镜1", NodeType: "text", NodeAction: "resource", Config: canvasdomain.NodeConfig{Text: &text}}
	director := realDirectorNode()
	track := uuid.New()
	timeline := canvasdomain.Node{ID: uuid.New(), Title: "时间线", NodeType: "timeline", NodeAction: "tool", Config: canvasdomain.NodeConfig{Timeline: &canvasdomain.TimelineConfig{Version: 1, AspectRatio: "16:9", FPS: 25, Tracks: []canvasdomain.TimelineTrack{{ID: track, Kind: "text", Label: "字幕", Visible: true}}, Clips: []canvasdomain.TimelineClip{{ID: uuid.New(), TrackID: track, Kind: "text", Title: "第一幕", DurationMS: 1000, Volume: 1, Text: "雨夜"}}, SubtitleStyle: canvasdomain.SubtitleStyle{FontSize: 32, Color: "#ffffff", Position: "bottom"}}}}
	input := agentwire.CanvasCommandsInput{CanvasID: document.ID, ExpectedRevision: document.Revision, Operations: []canvasdomain.Operation{{Type: "create_node", Node: &story}, {Type: "create_node", Node: &director}, {Type: "create_node", Node: &timeline}}}
	status, first, message := businessToolRequest(t, router, g, "canvas_commands", "structure", input)
	if status != 200 {
		t.Fatalf("structure status %d %s", status, message)
	}
	var result struct {
		Status   string          `json:"status"`
		Revision canvas.Revision `json:"revision"`
	}
	if err := json.Unmarshal(first.Result, &result); err != nil || result.Status != "accepted" {
		t.Fatal(string(first.Result), err)
	}
	status, replayed, message := businessToolRequest(t, router, g, "canvas_commands", "structure", input)
	if status != 200 || replayed.ReceiptID != first.ReceiptID {
		t.Fatal("replay", message)
	}
	var counts struct{ Nodes, Receipts, Commits int64 }
	if err := db.Raw(`SELECT (SELECT count(*) FROM canvas.node WHERE document_id=? AND NOT is_delete) nodes,(SELECT count(*) FROM canvas.collab_receipt WHERE document_id=?) receipts,(SELECT commit_seq FROM canvas.collab_document WHERE document_id=?) commits`, document.ID, document.ID, document.ID).Scan(&counts).Error; err != nil || counts.Nodes != 3 || counts.Receipts != 1 || counts.Commits != 1 {
		t.Fatal(counts, err)
	}
	status, _, _ = businessToolRequest(t, router, g, "canvas_commands", "stale", input)
	if status != 409 {
		t.Fatalf("stale command status %d", status)
	}
	// Primitive camera/shot and timeline fields use the same closed operation
	// schema as object-valued configuration; they must not be advertised as object-only.
	for _, tool := range b.Capabilities.Tools {
		if tool.Descriptor.Name != "canvas_commands" {
			continue
		}
		var schema map[string]any
		if json.Unmarshal(tool.Descriptor.Parameters, &schema) != nil {
			t.Fatal("tool schema")
		}
		value := schema["properties"].(map[string]any)["operations"].(map[string]any)["items"].(map[string]any)["properties"].(map[string]any)["value"].(map[string]any)
		if value["type"] == "object" {
			t.Fatal("primitive canvas operation advertised as object only")
		}
	}
	edit := agentwire.CanvasCommandsInput{CanvasID: document.ID, ExpectedRevision: int64(result.Revision), Operations: []canvasdomain.Operation{{Type: "set", NodeID: director.ID, Path: []string{"config", "director", "shots", "@" + director.Config.Director.Shots[0].ID.String(), "name"}, Value: json.RawMessage(`"已采用镜头"`)}, {Type: "set", NodeID: timeline.ID, Path: []string{"config", "timeline", "snapping"}, Value: json.RawMessage(`true`)}}}
	status, edited, message := businessToolRequest(t, router, g, "canvas_commands", "edit-structure", edit)
	if status != 200 {
		t.Fatalf("primitive structure edit %d %s", status, message)
	}
	if err := json.Unmarshal(edited.Result, &result); err != nil || result.Status != "accepted" {
		t.Fatal(string(edited.Result), err)
	}
	var editedName string
	if err := db.Raw(`SELECT config->'director'->'shots'->0->>'name' FROM canvas.node WHERE id=?`, director.ID).Scan(&editedName).Error; err != nil || editedName != "已采用镜头" {
		t.Fatal("actual adopted shot edit", editedName, err)
	}
	// A real media record is a fixture; adoption still runs the production owner
	// authorization/ready/moderation check in the final Yjs commit transaction.
	asset, location := uuid.New(), uuid.New()
	profile := "agent-canvas-fixture"
	bucket := "agent-canvas"
	key := "projects/" + g.Scope.ProjectID.String() + "/image/2026/11/" + asset.String() + ".png"
	if err := pgmedia.NewStorageRoutes(db).RegisterProfiles(t.Context(), []mediaapp.StorageProfile{{ID: profile, Provider: "cos", Endpoint: "http://127.0.0.1:1", SigningEndpoint: "http://127.0.0.1:1", Region: "us-east-1", Bucket: bucket}}); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO media.object_location(id,profile_id,bucket,object_key,state,byte_size,sha256,mime_type)VALUES(?,?,?,?,'accepted',1,repeat('a',64),'image/png')`, location, profile, bucket, key).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,object_location_id,file_name,mime_type,byte_size,sha256,moderation_status)VALUES(?,?,'image','upload','ready',?,?,'fixture.png','image/png',1,repeat('a',64),'passed')`, asset, g.Scope.ProjectID, key, location).Error; err != nil {
		t.Fatal(err)
	}
	image := canvasdomain.Node{ID: uuid.New(), Title: "已归档真实素材", NodeType: "image", NodeAction: "resource", RefType: "media_asset", RefID: &asset}
	adopt := agentwire.CanvasCommandsInput{CanvasID: document.ID, ExpectedRevision: int64(result.Revision), Operations: []canvasdomain.Operation{{Type: "create_node", Node: &image}}}
	status, adopted, message := businessToolRequest(t, router, g, "canvas_commands", "adopt", adopt)
	if status != 200 {
		raw, _ := json.Marshal(adopt)
		ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
		ctx.Request = httptest.NewRequestWithContext(t.Context(), "POST", "/", nil)
		_, cause := b.AtomicTool(ctx, "canvas_commands", domain.CallInput{Grant: g, Call: domain.CallIdentity{TaskID: "real-pg-task", CallID: "adopt", CheckpointID: "committed-boundary", Attempt: 1, ContractVersion: "v1", InputHash: domain.Hash(raw)}, Input: raw, MaxMicros: 1_000_000})
		t.Fatalf("adoption %d %s cause %v", status, message, cause)
	}
	if err := json.Unmarshal(adopted.Result, &result); err != nil || result.Status != "accepted" {
		t.Fatal(string(adopted.Result), err)
	}
	var refs int64
	if err := db.Raw(`SELECT count(*) FROM canvas.node WHERE document_id=? AND ref_id=? AND NOT is_delete`, document.ID, asset).Scan(&refs).Error; err != nil || refs != 1 {
		t.Fatal("actual archived media binding", refs, err)
	}
	if _, err := b.Store.Decide(t.Context(), actor, g.Scope.ProjectID, g.RootRunID, domain.DecisionInput{RequestID: uuid.New(), Action: "stop", ExpectedAuthorizationRevision: 1}); err != nil {
		t.Fatal(err)
	}
	adopt.ExpectedRevision = int64(result.Revision)
	adopt.Operations[0].Node = &canvasdomain.Node{ID: uuid.New(), Title: "late", NodeType: "text", NodeAction: "resource", Config: canvasdomain.NodeConfig{Text: &text}}
	status, _, _ = businessToolRequest(t, router, g, "canvas_commands", "after-stop", adopt)
	if status != 409 {
		t.Fatalf("stop admitted late command %d", status)
	}
}

type pausedCommandRuntime struct {
	canvas.YjsCommandRuntime
	entered, release chan struct{}
}

func (r pausedCommandRuntime) Commands(ctx context.Context, s canvas.YjsState, id uuid.UUID, p canvas.DocumentDTO) (canvas.YjsCandidate, error) {
	candidate, err := r.YjsCommandRuntime.Commands(ctx, s, id, p)
	if err != nil {
		return candidate, err
	}
	close(r.entered)
	select {
	case <-r.release:
		return candidate, nil
	case <-ctx.Done():
		return canvas.YjsCandidate{}, ctx.Err()
	}
}
func TestStopDuringRealYjsPreparationPreventsAllCanvasAndReceiptEffects(t *testing.T) {
	paused := pausedCommandRuntime{YjsCommandRuntime: canvasfixture.RuntimeClient(t), entered: make(chan struct{}), release: make(chan struct{})}
	db, b, router, actor, g := realCanvasBoundary(t, paused)
	status, created, message := businessToolRequest(t, router, g, "canvas_create", "create", map[string]any{"name": "Stop preparation fixture"})
	if status != 200 {
		t.Fatal(message)
	}
	var document canvasdomain.Document
	if json.Unmarshal(created.Result, &document) != nil {
		t.Fatal(message)
	}
	text := "must not publish"
	input := agentwire.CanvasCommandsInput{CanvasID: document.ID, ExpectedRevision: document.Revision, Operations: []canvasdomain.Operation{{Type: "create_node", Node: &canvasdomain.Node{ID: uuid.New(), NodeType: "text", NodeAction: "resource", Title: "late storyboard", Config: canvasdomain.NodeConfig{Text: &text}}}}}
	returned := make(chan int, 1)
	go func() {
		status, _, _ := businessToolRequest(t, router, g, "canvas_commands", "preparing", input)
		returned <- status
	}()
	select {
	case <-paused.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("real command did not prepare")
	}
	if _, err := b.Store.Decide(t.Context(), actor, g.Scope.ProjectID, g.RootRunID, domain.DecisionInput{RequestID: uuid.New(), Action: "stop", ExpectedAuthorizationRevision: 1}); err != nil {
		t.Fatal(err)
	}
	close(paused.release)
	if status := <-returned; status != 409 {
		t.Fatalf("Stop admitted prepared write %d", status)
	}
	var count int64
	for _, query := range []string{`SELECT count(*) FROM canvas.node WHERE document_id=?`, `SELECT count(*) FROM canvas.collab_document WHERE document_id=?`, `SELECT count(*) FROM canvas.collab_receipt WHERE document_id=?`} {
		if err := db.Raw(query, document.ID).Scan(&count).Error; err != nil || count != 0 {
			t.Fatal("prepared side effect survived Stop", count, err)
		}
	}
	if err := db.Raw(`SELECT count(*) FROM agent_business.call_receipt WHERE root_run_id=? AND call_id='preparing'`, g.RootRunID).Scan(&count).Error; err != nil || count != 0 {
		t.Fatal("uncommitted command receipt survived", count, err)
	}
}
