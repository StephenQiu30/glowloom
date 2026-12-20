package aigateway_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	gatewayapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operationdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
)

type testCanvasBindings map[uuid.UUID]canvas.Location

func (b testCanvasBindings) ReadDocumentBinding(_ context.Context, id uuid.UUID) (canvas.Location, error) {
	location, ok := b[id]
	if !ok {
		return canvas.Location{}, canvas.ErrNotFound
	}
	return location, nil
}

func TestCreationFreezesCanvasResultVersionAndPagesOriginalOperations(t *testing.T) {
	db, store, model, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	c := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db, Provider: providerFunc(func(context.Context, gatewayapp.Dispatch, func(json.RawMessage) error) (domain.Receipt, error) {
		t.Fatal("reading canvas task bindings must never dispatch a provider")
		return domain.Receipt{}, nil
	})}, Authorize: fixtureAuthority}
	canvas, other, node, otherNode := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	for id, target := range map[uuid.UUID]uuid.UUID{canvas: node, other: otherNode} {
		require.NoError(t, db.Exec("INSERT INTO canvas.document(id,project_id,name,revision) VALUES(?,?,'原镜头',7)", id, project).Error)
		require.NoError(t, db.Exec("INSERT INTO canvas.node(id,document_id,node_type,node_action,content_version,config,x,y) VALUES(?,?,'text','resource',9,'{}',0,0)", target, id).Error)
	}
	input := operationhttp.QuoteItemRequest{ModelKey: model.Name, Capability: "text.generate", Mode: "text_to_text", Prompt: "复核镜头", Params: json.RawMessage(`{"max_tokens":100}`), OutputCount: 1}
	source := operationdomain.CanvasSource{CanvasID: canvas, NodeID: node, Revision: 7}
	input.Source = &source
	first, err := c.Quote(t.Context(), actor, project, "first", input)
	require.NoError(t, err)
	require.NoError(t, db.Exec("UPDATE canvas.node SET content_version=10 WHERE id=?", node).Error)
	require.NoError(t, db.Exec("UPDATE canvas.document SET revision=8 WHERE id=?", canvas).Error)
	replay, err := c.Quote(t.Context(), actor, project, "first", input)
	require.NoError(t, err)
	require.Equal(t, first.OperationID, replay.OperationID)
	_, err = c.Quote(t.Context(), actor, project, "stale-target", input)
	require.ErrorIs(t, err, domain.ErrConflict)
	task, err := c.Task(t.Context(), actor, project, first.OperationID)
	require.NoError(t, err)
	require.Equal(t, "9", task.TargetContentVersion)
	source.Revision = 8
	second, err := c.Quote(t.Context(), actor, project, "second", input)
	require.NoError(t, err)
	task, err = c.Task(t.Context(), actor, project, second.OperationID)
	require.NoError(t, err)
	require.Equal(t, "10", task.TargetContentVersion)
	input.Source = &operationdomain.CanvasSource{CanvasID: other, NodeID: otherNode, Revision: 7}
	_, err = c.Quote(t.Context(), actor, project, "another-canvas", input)
	require.NoError(t, err)
	input.Source = nil
	_, err = c.Quote(t.Context(), actor, project, "free-standing", input)
	require.NoError(t, err)
	c.CanvasBindings = testCanvasBindings{
		canvas: {CanvasID: canvas, ProjectID: project, ScopeID: actor.ScopeID},
		other:  {CanvasID: other, ProjectID: project, ScopeID: actor.ScopeID},
	}
	engine := gin.New()
	c.RegisterCreation(engine.Group("/api", func(ctx *gin.Context) { ctx.Set("principal", actor) }))
	read := func(query string, wantStatus int) operationhttp.TaskPageResponse {
		t.Helper()
		res := httptest.NewRecorder()
		request := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/projects/"+project.String()+"/operations?"+query, nil)
		engine.ServeHTTP(res, request)
		require.Equal(t, wantStatus, res.Code, res.Body.String())
		var page operationhttp.TaskPageResponse
		if wantStatus == http.StatusOK {
			require.NoError(t, json.Unmarshal(res.Body.Bytes(), &page))
		}
		return page
	}
	page := read("canvas_id="+canvas.String()+"&limit=1", http.StatusOK)
	require.Len(t, page.Items, 1)
	require.Equal(t, second.OperationID, page.Items[0].ID)
	require.NotNil(t, page.NextCursor)
	token := url.QueryEscape(*page.NextCursor)
	page = read("canvas_id="+canvas.String()+"&limit=1&cursor="+token, http.StatusOK)
	require.Len(t, page.Items, 1)
	require.Equal(t, first.OperationID, page.Items[0].ID)
	require.Nil(t, page.NextCursor)
	read("canvas_id="+other.String()+"&limit=1&cursor="+token, http.StatusUnprocessableEntity)
	require.Len(t, read("", http.StatusOK).Items, 4)
	read("canvas_id=", http.StatusUnprocessableEntity)
	// The canvas only looks up admitted node requests. Its lightweight
	// response contains no prompts, draft data, results or actor identities.
	bindings := func(query string, status int) []map[string]any {
		t.Helper()
		res := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/projects/"+project.String()+"/operations/canvas-nodes?"+query, nil)
		engine.ServeHTTP(res, req)
		require.Equal(t, status, res.Code, res.Body.String())
		if status != http.StatusOK {
			return nil
		}
		var page struct {
			Items []map[string]any `json:"items"`
		}
		require.NoError(t, json.Unmarshal(res.Body.Bytes(), &page))
		return page.Items
	}
	query := "canvas_id=" + canvas.String()
	require.Empty(t, bindings(query, http.StatusOK))
	require.NoError(t, store.Grant(t.Context(), actor.ScopeID, uuid.NewString(), 100))
	_, err = c.Confirm(t.Context(), actor, project, second.OperationID, "confirm-original")
	require.NoError(t, err)
	expected := []map[string]any{{"node_id": node.String(), "operation_id": second.OperationID.String()}}
	require.Equal(t, expected, bindings(query, http.StatusOK))
	require.Equal(t, expected, bindings(query+"&node_id="+node.String(), http.StatusOK))
	require.Empty(t, bindings(query+"&node_id="+otherNode.String(), http.StatusOK))
	require.Empty(t, bindings("canvas_id="+other.String(), http.StatusOK))
	bindings(query+"&node_id=broken", http.StatusUnprocessableEntity)
	bindings(query+"&cursor="+token, http.StatusUnprocessableEntity)
	foreignCanvas, foreignNode := uuid.New(), uuid.New()
	foreignProject := entrypointProject(t, db, actor)
	require.NoError(t, db.Exec("INSERT INTO canvas.document(id,project_id,name,revision) VALUES(?,?,'另一项目',7)", foreignCanvas, foreignProject).Error)
	require.NoError(t, db.Exec("INSERT INTO canvas.node(id,document_id,node_type,node_action,content_version,config,x,y) VALUES(?,?,'text','resource',2,'{}',0,0)", foreignNode, foreignCanvas).Error)
	read("canvas_id="+foreignCanvas.String(), http.StatusForbidden)
	bindings("canvas_id="+foreignCanvas.String(), http.StatusForbidden)
	input.Source = &operationdomain.CanvasSource{CanvasID: foreignCanvas, NodeID: foreignNode, Revision: 7}
	_, err = c.Quote(t.Context(), actor, project, "foreign", input)
	require.ErrorIs(t, err, domain.ErrForbidden)
	input.Source = &source
	invalid := actor
	invalid.SessionID = uuid.New()
	_, err = c.Quote(t.Context(), invalid, project, "revoked", input)
	require.ErrorIs(t, err, domain.ErrForbidden)
	// Insert a historical frozen source. The database rejects attempts to change
	// ai.creation.source after admission, including a backfill from the live node.
	prior, err := store.LoadQuote(t.Context(), actor.ScopeID, first.OperationID)
	require.NoError(t, err)
	call, err := gatewayapp.Prepare(model, actor.ID, actor.ScopeID, project, uuid.Nil, "creation/legacy", "creation", prior.Raw)
	require.NoError(t, err)
	legacy, err := store.Quote(t.Context(), call)
	require.NoError(t, err)
	require.NoError(t, db.Exec(`INSERT INTO ai.creation(id,scope_id,actor_id,project_id,source,draft,presentation,input_hash,actor,confirm_key)
        SELECT ?,scope_id,actor_id,project_id,source-'target_content_version',draft,jsonb_set(presentation,'{operation_id}',to_jsonb(?::uuid)),input_hash,actor,? FROM ai.creation WHERE id=?`,
		legacy.ID, legacy.ID, uuid.New(), first.OperationID).Error)
	task, err = c.Task(t.Context(), actor, project, legacy.ID)
	require.NoError(t, err)
	require.Empty(t, task.TargetContentVersion)
	require.Equal(t, node, task.Source.NodeID)
}
