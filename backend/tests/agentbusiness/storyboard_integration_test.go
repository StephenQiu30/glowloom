package agentbusiness_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	canvashttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/routerfixture"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	workspacewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/workspace"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	workspacehttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/http"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
)

func TestAgentStoryboardRealPostgresYjs(t *testing.T) {
	runtime := canvasfixture.RuntimeClient(t)
	db, b, router, actor, grant := realCanvasBoundary(t, runtime)
	status, created, message := businessToolRequest(t, router, grant, "canvas_create", "storyboard-canvas", map[string]any{"name": "港口初稿"})
	require.Equal(t, 200, status, message)
	var doc canvasdomain.Document
	require.NoError(t, json.Unmarshal(created.Result, &doc))
	require.NotEqual(t, uuid.Nil, doc.ID)

	scope := grant.Scope
	scope.CanvasID = &doc.ID
	admission := domain.Admission{RootRunID: uuid.New(), SessionID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(),
		ContentHash: domain.Hash([]byte("storyboard")), Scope: scope}
	require.NoError(t, b.Store.AdmitRun(t.Context(), admission))
	grant, err := b.Store.RegisterGrant(t.Context(), domain.GrantRequest{RootRunID: admission.RootRunID, SubmissionID: admission.SubmissionID, OwnerEpoch: 1,
		AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)

	// Formal shots belong to Canvas. Agent reads their evidence and can never
	// overwrite the board through the generic canvas_commands tool.
	editor := gin.New()
	editor.Use(func(c *gin.Context) { c.Set("principal", actor) })
	canvashttp.NewStoryboardHandler(routerfixture.CanvasYjs(db, runtime), nil).Register(editor.Group("/api"))
	boardPath := "/api/canvases/" + doc.ID.String() + "/storyboard"
	write := func(key uuid.UUID, command canvasdomain.StoryboardCommand, want int) canvas.StoryboardView {
		t.Helper()
		body, err := json.Marshal(command)
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, boardPath, bytes.NewReader(body))
		req.Header.Set("Idempotency-Key", key.String())
		req.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		editor.ServeHTTP(response, req)
		require.Equal(t, want, response.Code, response.Body.String())
		var view canvas.StoryboardView
		if want == http.StatusOK {
			require.NoError(t, json.Unmarshal(response.Body.Bytes(), &view))
			require.NotNil(t, view.Board)
		}
		return view
	}
	input := canvasdomain.StoryboardCommand{ExpectedRevision: doc.Revision, Shots: []canvasdomain.StoryboardDraft{
		{Title: "抵岸", Action: "渡轮缓缓靠岸", DurationMS: 4000},
		{Title: "告别", Action: "乘客回头遥望港口", DurationMS: 5000},
	}}
	publish := uuid.New()
	first := write(publish, input, http.StatusOK)
	require.Len(t, first.Board.Shots, 2)
	require.Equal(t, scope.ProjectID, first.ProjectID)
	require.Greater(t, first.Revision, doc.Revision)
	require.Equal(t, first, write(publish, input, http.StatusOK))

	left, right := first.Board.Shots[0], first.Board.Shots[1]
	status, evidenceReceipt, message := businessToolRequest(t, router, grant, evidence.SearchTool, "locate-shot", evidence.Query{Text: right.ID.String(), Kinds: []string{"storyboard_shot"}})
	require.Equal(t, 200, status, message)
	var search evidence.Result
	require.NoError(t, json.Unmarshal(evidenceReceipt.Result, &search))
	require.Len(t, search.Items, 1)
	require.Equal(t, right.ID, search.Items[0].ID)
	require.Equal(t, &first.Board.ID, search.Items[0].ParentID)
	require.Contains(t, search.Items[0].Excerpt, right.Action)
	checkEvidence := func() error {
		return evidencepg.VerifyModelReceipts(db, scope.ActorID, scope.OrgID, scope.ScopeID, scope.ProjectID, admission.SessionID, []uuid.UUID{evidenceReceipt.ReceiptID})
	}
	require.NoError(t, checkEvidence())

	memory := gin.New()
	memory.Use(func(c *gin.Context) { c.Set("principal", actor) })
	workspacehttp.RegisterProjectMemory(memory.Group("/api"), workspace.NewProjectMemories(routerfixture.Workspace(workspacewire.ProvideWorkspaceLifecycleStore(db), db), time.Now))
	memoryPath := "/api/projects/" + scope.ProjectID.String() + "/memory"
	memoryRequest := func(method, suffix string, key uuid.UUID, input any) *httptest.ResponseRecorder {
		t.Helper()
		body, err := json.Marshal(input)
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(t.Context(), method, memoryPath+suffix, bytes.NewReader(body))
		req.Header.Set("Idempotency-Key", key.String())
		req.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		memory.ServeHTTP(response, req)
		return response
	}
	projectMemory := map[string]any{"expected_revision": 0, "statement": "全片无旁白"}
	localMemory := map[string]any{"shot_id": right.ID, "expected_revision": 0, "statement": "只在本镜加入一句独白"}
	baseMemory := memoryRequest(http.MethodPut, "/audio", uuid.New(), projectMemory)
	require.Equal(t, http.StatusOK, baseMemory.Code, baseMemory.Body.String())
	localKey := uuid.New()
	local := memoryRequest(http.MethodPut, "/audio", localKey, localMemory)
	require.Equal(t, http.StatusOK, local.Code, local.Body.String())
	repeatLocal := memoryRequest(http.MethodPut, "/audio", localKey, localMemory)
	require.Equal(t, http.StatusOK, repeatLocal.Code, repeatLocal.Body.String())
	require.JSONEq(t, local.Body.String(), repeatLocal.Body.String())
	reuse := memoryRequest(http.MethodPut, "/audio", localKey, projectMemory)
	require.Equal(t, http.StatusConflict, reuse.Code, reuse.Body.String())
	invalidTarget := memoryRequest(http.MethodGet, "?shot_id="+uuid.NewString(), uuid.Nil, nil)
	require.Equal(t, http.StatusNotFound, invalidTarget.Code, invalidTarget.Body.String())
	globalList := memoryRequest(http.MethodGet, "", uuid.Nil, nil)
	require.Contains(t, globalList.Body.String(), "全片无旁白")
	require.NotContains(t, globalList.Body.String(), "只在本镜加入一句独白")
	localList := memoryRequest(http.MethodGet, "?shot_id="+right.ID.String(), uuid.Nil, nil)
	require.Contains(t, localList.Body.String(), "只在本镜加入一句独白")
	require.NotContains(t, localList.Body.String(), "全片无旁白")

	status, localEvidence, message := businessToolRequest(t, router, grant, evidence.SearchTool, "local-rule", evidence.Query{ShotID: &right.ID})
	require.Equal(t, http.StatusOK, status, message)
	var localSearch evidence.Result
	require.NoError(t, json.Unmarshal(localEvidence.Result, &localSearch))
	require.Len(t, localSearch.Items, 1)
	require.Equal(t, &right.ID, localSearch.Items[0].ParentID)
	require.Equal(t, "只在本镜加入一句独白", localSearch.Items[0].Excerpt)
	status, siblingEvidence, message := businessToolRequest(t, router, grant, evidence.SearchTool, "sibling-rule", evidence.Query{ShotID: &left.ID})
	require.Equal(t, http.StatusOK, status, message)
	require.JSONEq(t, `{"status":"no_match","retrieval_mode":"lexical","items":[]}`, string(siblingEvidence.Result))
	lexical, err := evidencepg.Search(db, scope.ProjectID, evidence.Query{Text: "audio"})
	require.NoError(t, err)
	require.NotEmpty(t, lexical.Items)
	for _, item := range lexical.Items {
		require.NotEqual(t, "shot_decision", item.Kind)
	}
	checkLocal := func() error {
		return evidencepg.VerifyModelReceipts(db, scope.ActorID, scope.OrgID, scope.ScopeID, scope.ProjectID, admission.SessionID, []uuid.UUID{localEvidence.ReceiptID})
	}
	require.NoError(t, checkLocal())

	move := canvasdomain.StoryboardCommand{BoardID: &first.Board.ID, ExpectedRevision: first.Revision, Move: &canvasdomain.StoryboardMove{ShotID: right.ID, BeforeID: &left.ID}}
	write(publish, move, http.StatusConflict)
	second := write(uuid.New(), move, http.StatusOK)
	require.Equal(t, []canvasdomain.StoryboardShot{right, left}, second.Board.Shots)
	require.NoError(t, checkEvidence(), "reordering preserves evidence")

	edit := canvasdomain.StoryboardCommand{BoardID: &first.Board.ID, ExpectedRevision: second.Revision, Edit: &canvasdomain.StoryboardEdit{
		ShotID: right.ID, ExpectedRevision: right.Revision, Field: "action", Value: json.RawMessage(`"她注视渐远的港口"`),
	}}
	saved := write(uuid.New(), edit, http.StatusOK)
	require.Equal(t, "她注视渐远的港口", saved.Board.Shots[0].Action)
	require.Equal(t, right.ID, saved.Board.Shots[0].ID)
	require.Equal(t, right.Revision+1, saved.Board.Shots[0].Revision)
	require.Equal(t, left, saved.Board.Shots[1])
	require.ErrorIs(t, checkEvidence(), evidencepg.ErrStale)
	status, oldEvidence, message := businessToolRequest(t, router, grant, evidence.ReadTool, "old-shot", search.Items[0].Reference)
	require.Equal(t, 200, status, message)
	var pinned evidence.Result
	require.NoError(t, json.Unmarshal(oldEvidence.Result, &pinned))
	require.Equal(t, "changed", pinned.Status)
	require.Empty(t, pinned.Items)

	require.NoError(t, checkLocal(), "an unrelated shot field update preserves local memory")
	withdraw := map[string]any{"shot_id": right.ID, "expected_revision": 1, "withdraw": true}
	withdrawn := memoryRequest(http.MethodPut, "/audio", uuid.New(), withdraw)
	require.Equal(t, http.StatusOK, withdrawn.Code, withdrawn.Body.String())
	require.ErrorIs(t, checkLocal(), evidencepg.ErrStale)
	localHistory := memoryRequest(http.MethodGet, "/audio?shot_id="+right.ID.String(), uuid.Nil, nil)
	require.Equal(t, http.StatusOK, localHistory.Code, localHistory.Body.String())
	require.Contains(t, localHistory.Body.String(), "只在本镜加入一句独白")
	require.Contains(t, localHistory.Body.String(), `"withdrawn":true`)

	write(uuid.New(), edit, http.StatusConflict)
	require.Equal(t, first, write(publish, input, http.StatusOK), "replay after editing returns the original receipt")

	status, _, message = businessToolRequest(t, router, grant, "canvas_commands", "erase-board", agentwire.CanvasCommandsInput{
		CanvasID: doc.ID, ExpectedRevision: saved.Revision,
		Operations: []canvasdomain.Operation{{Type: "delete_node", NodeID: saved.Board.ID}},
	})
	require.NotEqual(t, 200, status, message)

	status, reopened, message := businessToolRequest(t, router, grant, "canvas_snapshot", "reopen", map[string]any{"canvas_id": doc.ID})
	require.Equal(t, http.StatusOK, status, message)
	var snapshot struct {
		Document  canvas.DocumentDTO `json:"document"`
		CommitSeq canvas.Revision    `json:"commit_seq"`
	}
	require.NoError(t, json.Unmarshal(reopened.Result, &snapshot))
	require.Equal(t, saved.CanvasID, snapshot.Document.ID)
	require.Equal(t, saved.ProjectID, snapshot.Document.ProjectID)
	require.Equal(t, saved.CommitSeq, snapshot.CommitSeq)
	require.Equal(t, saved.Revision, int64(snapshot.Document.Revision))
	require.Len(t, snapshot.Document.Nodes, 1)
	board := snapshot.Document.Nodes[0]
	require.Equal(t, saved.Board.ID, board.ID)
	require.NotNil(t, board.Config.Storyboard)
	require.Equal(t, saved.Board.Shots, board.Config.Storyboard.Shots)
}
