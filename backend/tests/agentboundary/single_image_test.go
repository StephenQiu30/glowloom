package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

func TestSingleImageLimitWithExplicitProductionSkill(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	store, _ := agentfixture.FundTextModel(t, env.db, scope, uuid.New())
	require.NoError(t, store.Grant(t.Context(), scope.ScopeID, "grant/"+uuid.NewString(), 500))
	model := agentfixture.PublishFramedImageModel(t, store)
	provider := agentfixture.FramedReceipt(t, 36, 64)
	objects, _ := episodeObjects(t, env)
	runtime := &aigateway.Runtime{DB: env.db, Provider: provider, Objects: objects}
	var calls atomic.Int32
	boundary := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		for _, tool := range in.Tools {
			name := strings.TrimPrefix(tool.Name, "glowloom_")
			if strings.Contains(name, "batch") || name == "canvas_create_scene" || name == "canvas_append_drafts" || name == "operation_confirm" || name == "canvas_commands" {
				return domain.CallResult{}, fmt.Errorf("escaped single quote %s", name)
			}
		}
		n := calls.Add(1)
		if n == 1 {
			if !strings.Contains(string(raw), "画幅必须是 9:16") {
				return domain.CallResult{}, fmt.Errorf("missing single frame")
			}
			return in.call(n, "operation_quote", map[string]any{"model_key": model.Name, "capability": model.Capability, "mode": "text2image", "prompt": "雨夜站台", "params": map[string]string{"aspect_ratio": "9:16"}, "output_count": 1})
		}
		var op struct {
			ID uuid.UUID `json:"operation_id"`
		}
		if n != 2 || json.Unmarshal(in.toolResult(), &op) != nil || op.ID == uuid.Nil {
			return domain.CallResult{}, fmt.Errorf("unexpected quote response at %d", n)
		}
		return in.call(n, "operation_propose", op)
	}).WithGateway(runtime)
	client, runs, _ := openPublicApproval(t, env, actor, scope, boundary)
	var skills []domain.SkillVersion
	decode(t, requestJSON(t, client, http.MethodGet, strings.Split(runs, "/sessions/")[0]+"/skills", nil, nil, 200), &skills)
	var digest string
	const method = "short-drama-produce"
	for _, s := range skills {
		if s.Enabled && s.BuiltinName == method {
			digest = s.ResourceHash
		}
	}
	require.Len(t, digest, 64)
	body := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "input": boundaryDraft("沿用多镜制作方法，这次只要一张竖图，9:16。"), "budget_micros": 1_000_000, "manifest": map[string]any{"model_key": "boundary-fixture", "max_tokens": 256, "max_micros": 10, "builtin_skills": []map[string]string{{"name": method, "digest": digest}}}}
	var accepted runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, http.MethodPost, runs, body, nil, 202), &accepted)
	path := runs + "/" + accepted.RootRunId
	snap := waitState(t, client, path, "waiting_approval")
	require.Contains(t, fmt.Sprint(snap.Manifest["builtin_skills"]), digest)
	proposal := snap.State.Proposal
	require.NotNil(t, proposal)
	require.Zero(t, provider.Sends)
	var id struct {
		ID uuid.UUID `json:"operation_id"`
	}
	raw, err := json.Marshal(proposal.Candidate)
	require.NoError(t, err)
	// A quote outside a canvas must not pin an unrelated draft.
	var candidate map[string]json.RawMessage
	decode(t, raw, &candidate)
	require.NotContains(t, candidate, "node_id")
	decode(t, raw, &id)
	require.NotEqual(t, uuid.Nil, id.ID)
	decision := domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: proposal.AuthorizationRevision, ProposalID: uuid.MustParse(proposal.ProposalId), CandidateHash: proposal.CandidateHash}
	requestJSON(t, client, "POST", path+"/commands", decision, nil, 200)
	waitState(t, client, path, "completed")
	var order []struct {
		ID          uuid.UUID
		Mode, Ratio string
		OutputCount int
	}
	require.NoError(t, env.db.Raw("SELECT r.id, (q.contract#>>'{Raw,output_count}')::int AS output_count, q.contract#>>'{Raw,mode}' AS mode, q.contract#>>'{Raw,params,aspect_ratio}' AS ratio FROM ai.request r JOIN ai.quote q ON r.id=q.id WHERE r.run_id=?", accepted.RootRunId).Scan(&order).Error)
	require.Len(t, order, 1)
	require.Equal(t, id.ID, order[0].ID)
	require.Equal(t, 1, order[0].OutputCount)
	require.Equal(t, "text2image", order[0].Mode)
	require.Equal(t, "9:16", order[0].Ratio)
	_, err = (aigateway.Creation{Runtime: runtime}).Execute(t.Context(), taskruntime.Job{BusinessID: id.ID.String()})
	require.NoError(t, err)
	require.NoError(t, runtime.Deliver(t.Context(), id.ID))
	require.NoError(t, runtime.Deliver(t.Context(), id.ID))
	require.Equal(t, 1, provider.Sends)
	var delivered []string
	require.NoError(t, env.db.Raw("SELECT manifest->>'aspect_ratio' FROM ai.output WHERE request_id=? and manifest->>'kind'='image'", id.ID).Scan(&delivered).Error)
	require.Equal(t, []string{"9:16"}, delivered)
	var geometry struct{ Width, Height int }
	require.NoError(t, env.db.Raw("SELECT m.width, m.height FROM ai.output o JOIN media.media_asset m ON m.id=o.asset_id WHERE o.request_id=?", id.ID).Scan(&geometry).Error)
	require.Equal(t, 36, geometry.Width)
	require.Equal(t, 64, geometry.Height)
	require.EqualValues(t, 2, calls.Load())
}

func TestRequoteSingleImageUsesEditedCanvasFrame(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	store, _ := agentfixture.FundTextModel(t, env.db, scope, uuid.New())
	require.NoError(t, store.Grant(t.Context(), scope.ScopeID, "grant/"+uuid.NewString(), 500))
	model := agentfixture.PublishFramedImageModel(t, store)
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	docStore := pgcanvas.NewScopedStore(db, nil, mediawire.NewWorkerCanvasProjectAccess)
	editor := canvasfixture.NewService(docStore)
	doc, err := editor.Create(t.Context(), actor, scope.ProjectID, uuid.NewString(), canvas.CreateInput{Name: "画幅改稿"})
	require.NoError(t, err)
	scope.CanvasID = &doc.ID
	node := graph.Node{ID: uuid.New(), NodeType: graph.NodeTypeImageGeneration, NodeAction: graph.NodeActionGenerate, Title: "车站", Config: graph.NodeConfig{Draft: &graph.Draft{Prompt: "雨夜站台", AspectRatio: "9:16", CandidateCount: 1}}}
	_, err = editor.Edit(t.Context(), actor, doc.ID, uuid.NewString(), canvasfixture.EditInput{Operations: canvasfixture.Nodes([]graph.Node{node})})
	require.NoError(t, err)
	read := func() canvas.YjsState {
		s, e := docStore.LoadYjs(t.Context(), actor, doc.ID)
		require.NoError(t, e)
		return s
	}
	initial := read()
	provider := agentfixture.FramedReceipt(t, 48, 48)
	objects, _ := episodeObjects(t, env)
	runtime := &aigateway.Runtime{DB: env.db, Provider: provider, Objects: objects}
	var calls atomic.Int32
	boundary := agentwire.NewBoundary(db, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if e := json.Unmarshal(raw, &in); e != nil {
			return domain.CallResult{}, e
		}
		n := calls.Add(1)
		if n%2 == 1 {
			// Neither the prompt nor the model's tool arguments supply a canvas revision.
			// The only source of the display ratio is the freshly authorized node.
			ratio := ""
			for _, v := range []string{"1:1", "9:16"} {
				if strings.Contains(string(raw), "画幅必须是 "+v) {
					ratio = v
				}
			}
			if ratio == "" {
				return domain.CallResult{}, fmt.Errorf("missing pinned frame for step %d", n)
			}
			return in.call(n, "operation_quote", map[string]any{"model_key": model.Name, "capability": "image.generate", "mode": "text2image", "prompt": "雨夜站台", "params": map[string]string{"aspect_ratio": ratio}, "output_count": 1})
		}
		var op struct {
			ID uuid.UUID `json:"operation_id"`
		}
		if json.Unmarshal(in.toolResult(), &op) != nil || op.ID == uuid.Nil {
			return domain.CallResult{}, fmt.Errorf("expected current quote")
		}
		return in.call(n, "operation_propose", op)
	}).WithCanvasRuntime(canvasfixture.RuntimeClient(t)).WithGateway(runtime)
	start := func(state canvas.YjsState) (*http.Client, string, string, domain.DecisionInput) {
		t.Helper()
		client, runs, _ := openPublicApproval(t, env, actor, scope, boundary)
		pin := map[string]any{"canvas_id": doc.ID, "revision": fmt.Sprint(state.CommandDocument.Revision), "commit_seq": fmt.Sprint(state.CommitSeq), "node_ids": []uuid.UUID{node.ID}}
		body := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "canvas_id": doc.ID, "input": boundaryDraft("只要一张图，按节点当前画幅重新报价。"), "budget_micros": 1_000_000, "manifest": map[string]any{"model_key": "boundary-fixture", "max_tokens": 256, "max_micros": 10, "canvas_references": pin}}
		var accepted runtimeclient.AcceptedRun
		decode(t, requestJSON(t, client, "POST", runs, body, nil, 202), &accepted)
		path := runs + "/" + accepted.RootRunId
		p := waitState(t, client, path, "waiting_approval").State.Proposal
		require.NotNil(t, p)
		require.NotNil(t, p.CanvasRevision)
		require.Equal(t, state.CommandDocument.Revision, *p.CanvasRevision)
		return client, path, accepted.RootRunId, domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: p.AuthorizationRevision, ProposalID: uuid.MustParse(p.ProposalId), CandidateHash: p.CandidateHash}
	}
	old, path, oldID, previous := start(initial)
	require.Equal(t, "9:16", episodeNode(t, initial, node.ID).Config.Draft.AspectRatio)
	_, err = editor.Edit(t.Context(), actor, doc.ID, uuid.NewString(), canvasfixture.EditInput{Operations: []graph.Operation{canvasfixture.Field(node.ID, []string{"config", "draft", "aspect_ratio"}, "1:1")}})
	require.NoError(t, err)
	revised := read()
	require.Greater(t, revised.CommandDocument.Revision, initial.CommandDocument.Revision)
	requestJSON(t, old, "POST", path+"/commands", previous, nil, 409)
	var orders int
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", oldID).Row().Scan(&orders))
	require.Zero(t, orders)
	client, endpoint, run, decision := start(revised)
	require.NotEqual(t, decision.CandidateHash, previous.CandidateHash)
	require.Zero(t, provider.Sends)
	requestJSON(t, client, "POST", endpoint+"/commands", decision, nil, 200)
	waitState(t, client, endpoint, "completed")
	var frozen struct {
		ID    uuid.UUID
		Ratio string
	}
	require.NoError(t, env.db.Raw("SELECT r.id,q.contract#>>'{Raw,params,aspect_ratio}' AS ratio FROM ai.request r JOIN ai.quote q ON r.id=q.id WHERE r.run_id=?", run).Scan(&frozen).Error)
	require.Equal(t, "1:1", frozen.Ratio)
	_, err = (aigateway.Creation{Runtime: runtime}).Execute(t.Context(), taskruntime.Job{BusinessID: frozen.ID.String()})
	require.NoError(t, err)
	require.NoError(t, runtime.Deliver(t.Context(), frozen.ID))
	require.Equal(t, 1, provider.Sends)
	after := read()
	require.Equal(t, revised.CommandDocument, after.CommandDocument)
	require.Equal(t, revised.CommitSeq, after.CommitSeq)
	require.EqualValues(t, 4, calls.Load())

	// A new session can page past the current order to the previous quote,
	// but cannot reuse that cursor across canvases or creators.
	list := func(actor uuid.UUID, canvas, after *uuid.UUID) []uuid.UUID {
		ids, err := gatewaypg.RecentStudioIDs(t.Context(), env.db, scope.ScopeID, scope.ProjectID, actor, canvas, after, 1)
		require.NoError(t, err)
		return ids
	}
	first := list(scope.ActorID, scope.CanvasID, nil)
	require.Equal(t, []uuid.UUID{frozen.ID}, first)
	older := list(scope.ActorID, scope.CanvasID, &first[0])
	require.Len(t, older, 1)
	require.NotEqual(t, first[0], older[0])
	other := uuid.New()
	require.Empty(t, list(other, scope.CanvasID, &first[0]))
	require.Empty(t, list(scope.ActorID, &other, &first[0]))
}
