package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

// The model chooses a single quotation without inventing a node ID.
// Pi, MCP, A2A, both stores and the decision path are real.
func TestProducerLinksCanvasBeforeImageApproval(t *testing.T) {
	if os.Getenv("GLOWLOOM_TEST_CANVAS_SERVICE_DB_DSN") == "" {
		t.Skip("requires independent Canvas")
	}
	for _, scenario := range []string{"approve", "reject", "revised", "reuse", "follow", "original", "changed", "studio", "continuation", "requote"} {
		t.Run(scenario, func(t *testing.T) { verifyLinkedImage(t, scenario) })
	}
}

func verifyLinkedImage(t *testing.T, scenario string) {
	env, actor, scope := publicApprovalEnvironment(t)
	board := uuid.New()
	scope.CanvasID = &board
	store, _ := agentfixture.FundTextModel(t, env.db, scope, uuid.New())
	require.NoError(t, store.Grant(t.Context(), scope.ScopeID, "grant/"+uuid.NewString(), 500))
	model := agentfixture.PublishFramedImageModel(t, store)
	provider := agentfixture.FramedReceipt(t, 36, 64)
	objects, _ := episodeObjects(t, env)
	runtime := &aigateway.Runtime{DB: env.db, Provider: provider, Objects: objects}
	var calls, notifications atomic.Int32
	var textTurn atomic.Bool
	continuation := scenario == "continuation"
	studio := scenario == "studio" || scenario == "requote" || continuation
	verbatim := scenario == "original" || scenario == "changed" || studio
	textTurn.Store(scenario == "follow" || verbatim)
	description := "末班车驶入雨夜的站台，一把红伞映在积水中。"
	if scenario == "reuse" || verbatim {
		// The selected text is longer than the 160-character Canvas overview.
		description = strings.Repeat(description, 9) + "最后一排仍亮着灯。"
	}
	var manuscript atomic.Value
	manuscript.Store(description)
	expected := description
	boundary := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		n := calls.Add(1)
		if studio {
			// The model describes the work. It receives no callable functions
			// and cannot select a destination, approve an order or rewrite the source.
			if n != 1 || in.ModelKey != "boundary-chat-only" || len(in.Tools) != 0 {
				return domain.CallResult{}, fmt.Errorf("unexpected chat-only dispatch on request %d", n)
			}
			output := manuscript.Load().(string)
			if !textTurn.Load() {
				data, err := json.Marshal(map[string]any{"model_key": model.Name, "params": map[string]string{"aspect_ratio": "9:16"}})
				if err != nil {
					return domain.CallResult{}, err
				}
				output = string(data)
			}
			msg, err := json.Marshal(map[string]any{"output": output, "usage": map[string]int{"input_tokens": 4, "output_tokens": 8}})
			return domain.CallResult{Status: domain.CallStatusCompleted, Result: msg}, err
		}
		if textTurn.Load() && n == 1 {
			for _, tool := range in.Tools {
				if strings.Contains(tool.Name, "operation_") {
					return domain.CallResult{}, fmt.Errorf("unexpected media tool in text-only turn: %s", tool.Name)
				}
			}
			return in.call(n, "canvas_create_scene", map[string]any{"title": "末班车", "text": description})
		}
		if n != 1 {
			return domain.CallResult{}, fmt.Errorf("expected host to prepare the image approval before step %d", n)
		}
		args := map[string]any{"model_key": model.Name, "params": map[string]string{"aspect_ratio": "9:16"}}
		if !verbatim {
			args["prompt"] = description
		}
		return in.call(n, "operation_quote", args)
	}).WithGateway(runtime)
	canvasDB, lifecycle := isolatedCanvasMCP(t, env, boundary, scope, func(id uuid.UUID) {
		if id == board {
			notifications.Add(1)
		}
	})
	runtime.CanvasInputs = lifecycle
	var child *os.Process
	env.started = func(p *os.Process) { child = p }
	client, base, stopRelay := servePublicApproval(t, env, actor, scope, boundary)
	runs, session := newApprovalSession(t, client, base, scope)
	manifest := map[string]any{"model_key": "boundary-fixture", "max_tokens": 256, "max_micros": 10}
	if studio {
		manifest["model_key"] = "boundary-chat-only"
		manifest["studio_context"] = map[string]any{}
	}
	var reference uuid.UUID
	var version int64
	if textTurn.Load() {
		var first runtimeclient.AcceptedRun
		goal := "在画布新建一个文本节点，内容是“" + description + "”。先不要生图。"
		if verbatim {
			goal = "请在画布上新建一个文本节点，写一段雨夜的末班车场景。先不要生图。"
		}
		if studio {
			goal = "雨夜车站选项\n道具：红伞\n就按这些选择写一份场景设定稿，先不出图。"
		}
		if continuation {
			goal = "开场方向：末班车\n就按这个方向写第一场戏，站台上有一把红伞。"
		}
		start := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "canvas_id": board, "input": boundaryDraft(goal), "budget_micros": 1_000_000, "manifest": manifest}
		decode(t, requestJSON(t, client, "POST", runs, start, nil, 202), &first)
		initial := waitState(t, client, runs+"/"+first.RootRunId, "completed")
		version = initial.State.ExecutionRevision
		require.Nil(t, initial.State.Proposal)
		require.Zero(t, provider.Sends)
		require.EqualValues(t, 1, calls.Swap(0))
		require.EqualValues(t, 1, notifications.Swap(0))
		created, err := lifecycle.ProductionState(t.Context(), env.db, actor, board)
		require.NoError(t, err)
		require.Len(t, created.CommandDocument.Nodes, 1)
		reference = created.CommandDocument.Nodes[0].ID
		require.Equal(t, graph.NodeTypeText, created.CommandDocument.Nodes[0].NodeType)
		if continuation {
			// No skills or explicit canvas pins. Every turn must preserve the
			// same manuscript and the next quote must contain its final text.
			for _, step := range []struct{ goal, suffix string }{
				{"接着往下写，车门打开了。", "车门开了，地板上只有一串湿脚印。"},
				{"再续写一段，留下悬念。", "她刚迈上车，身后便响起自己的声音。"},
			} {
				manuscript.Store(step.suffix)
				start["request_id"] = uuid.NewString()
				start["expected_execution_revision"] = version
				start["input"] = boundaryDraft(step.goal)
				var next runtimeclient.AcceptedRun
				decode(t, requestJSON(t, client, "POST", runs, start, nil, 202), &next)
				result := waitState(t, client, runs+"/"+next.RootRunId, "completed")
				version = result.State.ExecutionRevision
				require.Nil(t, result.State.Proposal)
				require.Zero(t, provider.Sends)
				require.EqualValues(t, 1, calls.Swap(0))
				require.EqualValues(t, 1, notifications.Swap(0))
				updated, err := lifecycle.ProductionState(t.Context(), env.db, actor, board)
				require.NoError(t, err)
				require.Len(t, updated.CommandDocument.Nodes, 1)
				require.Equal(t, reference, updated.CommandDocument.Nodes[0].ID)
				require.Equal(t, created.CommitSeq+1, updated.CommitSeq)
				require.Equal(t, created.CommandDocument.Revision+1, updated.CommandDocument.Revision)
				text, err := updated.CommandDocument.Nodes[0].TextInput()
				require.NoError(t, err)
				expected += "\n\n" + step.suffix
				require.Equal(t, expected, text.PlainText)
				created = updated
			}
		}
		textTurn.Store(false)
		if scenario == "changed" {
			another := graph.Node{ID: uuid.New(), NodeType: "text", NodeAction: "resource", Title: "同名的末班车", Config: graph.NodeConfig{Text: &description}}
			_, err = lifecycle.CommitProduction(t.Context(), env.db, actor, board, canvas.YjsCommandInput{
				CommandID: uuid.New(), SessionID: uuid.New(), ExpectedRevision: created.CommandDocument.Revision, ExpectedCommitSeq: &created.CommitSeq,
				Operations: canvasfixture.Nodes([]graph.Node{another}),
			})
			require.NoError(t, err)
			notifications.Store(0)
		}
	}
	if scenario == "reuse" {
		before, err := lifecycle.ProductionState(t.Context(), env.db, actor, board)
		require.NoError(t, err)
		reference = uuid.New()
		original := graph.Node{ID: reference, NodeType: "text", NodeAction: "resource", Title: "站台", Config: graph.NodeConfig{Text: &description}}
		_, err = lifecycle.CommitProduction(t.Context(), env.db, actor, board, canvas.YjsCommandInput{
			CommandID: uuid.New(), SessionID: uuid.New(), ExpectedRevision: before.CommandDocument.Revision, ExpectedCommitSeq: &before.CommitSeq,
			Operations: canvasfixture.Nodes([]graph.Node{original}),
		})
		require.NoError(t, err)
		pinned, err := lifecycle.ProductionState(t.Context(), env.db, actor, board)
		require.NoError(t, err)
		manifest["canvas_references"] = map[string]any{"canvas_id": board, "revision": fmt.Sprint(pinned.CommandDocument.Revision), "commit_seq": fmt.Sprint(pinned.CommitSeq), "node_ids": []uuid.UUID{reference}}
		notifications.Store(0)
	}
	body := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": version, "canvas_id": board, "input": boundaryDraft("根据刚才的雨夜车站画面，只生成一张竖图，9:16。"), "budget_micros": 1_000_000, "manifest": manifest}
	if verbatim {
		body["input"] = boundaryDraft("用刚才写的那段原文生成一张 9:16 的图片。")
	}
	if studio {
		body["input"] = boundaryDraft("按刚才的场景设定稿，生成一张竖版图片。")
	}
	if continuation {
		body["input"] = boundaryDraft("按刚才写的那段原文生成一张竖版剧照。")
	}
	var accepted runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, "POST", runs, body, nil, 202), &accepted)
	path := runs + "/" + accepted.RootRunId
	if scenario == "changed" {
		stopped := waitState(t, client, path, "failed")
		require.Nil(t, stopped.State.Proposal)
		require.Zero(t, calls.Load())
		require.Zero(t, notifications.Load())
		require.Zero(t, provider.Sends)
		return
	}
	view := waitState(t, client, path, "waiting_approval")
	require.Zero(t, provider.Sends)
	require.EqualValues(t, 1, calls.Load())
	require.EqualValues(t, 1, notifications.Load())
	p := view.State.Proposal
	require.NotNil(t, p)
	var binding struct {
		Board     uuid.UUID `json:"canvas_id"`
		Node      uuid.UUID `json:"node_id"`
		Operation uuid.UUID `json:"operation_id"`
		Revision  int64     `json:"canvas_revision"`
	}
	raw, err := json.Marshal(p.Candidate)
	require.NoError(t, err)
	decode(t, raw, &binding)
	require.Equal(t, board, binding.Board)
	require.NotEqual(t, uuid.Nil, binding.Node)
	require.NotEqual(t, uuid.Nil, binding.Operation)
	// The authorization candidate carries immutable coordinates. The actual
	// prompt is retained by the gateway and is not copied into event metadata.
	quoted, err := aigateway.LockPendingCreationQuote(t.Context(), env.db, actor, scope.ProjectID, uuid.MustParse(accepted.RootRunId), binding.Operation, "agent_creation")
	require.NoError(t, err)
	require.Equal(t, expected, quoted.Quote.FinalPrompt)
	require.Equal(t, binding.Node, quoted.Source.NodeID)
	current, err := lifecycle.ReadDocumentMetadata(t.Context(), board)
	require.NoError(t, err)
	require.Equal(t, current.Revision, binding.Revision)
	scene, err := lifecycle.ProductionState(t.Context(), env.db, actor, board)
	require.NoError(t, err)
	require.Len(t, scene.CommandDocument.Nodes, 2)
	require.Len(t, scene.CommandDocument.Edges, 1)
	require.Equal(t, binding.Node, scene.CommandDocument.Edges[0].TargetNodeID)
	if reference != uuid.Nil {
		require.Equal(t, reference, scene.CommandDocument.Edges[0].SourceNodeID)
	}
	var writes int64
	require.NoError(t, canvasDB.Table("canvas.mcp_call_receipt").Where("run_id = ? AND document_id = ?", accepted.RootRunId, board).Count(&writes).Error)
	require.EqualValues(t, 1, writes)
	bindings := func() []gatewaypg.CanvasOperationNode {
		rows, err := gatewaypg.CanvasOperationNodes(t.Context(), env.db, scope.ScopeID, scope.ProjectID, board, uuid.Nil, uuid.Nil, 10)
		require.NoError(t, err)
		return rows
	}
	require.Empty(t, bindings())
	decision := domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: p.AuthorizationRevision, ProposalID: uuid.MustParse(p.ProposalId), CandidateHash: p.CandidateHash}
	if scenario != "approve" && !studio {
		if scenario == "revised" {
			before, err := lifecycle.ProductionState(t.Context(), env.db, actor, board)
			require.NoError(t, err)
			text := "改用清晨的第一班车。"
			edit := graph.Node{ID: uuid.New(), NodeType: "text", NodeAction: "resource", Title: "拍摄备注", Config: graph.NodeConfig{Text: &text}}
			_, err = lifecycle.CommitProduction(t.Context(), env.db, actor, board, canvas.YjsCommandInput{
				CommandID: uuid.New(), SessionID: uuid.New(), ExpectedRevision: binding.Revision, ExpectedCommitSeq: &before.CommitSeq,
				Operations: canvasfixture.Nodes([]graph.Node{edit}),
			})
			require.NoError(t, err)
			changed, err := lifecycle.ReadDocumentMetadata(t.Context(), board)
			require.NoError(t, err)
			require.Greater(t, changed.Revision, binding.Revision)
			requestJSON(t, client, "POST", path+"/commands", decision, nil, 409)
		} else {
			decision.Action = "reject"
			requestJSON(t, client, "POST", path+"/commands", decision, nil, 200)
			waitState(t, client, path, "cancelled")
		}
		var orders int64
		require.NoError(t, env.db.Table("ai.request").Where("run_id=?", accepted.RootRunId).Count(&orders).Error)
		require.Zero(t, orders)
		require.Empty(t, bindings())
		require.Zero(t, provider.Sends)
		return
	}
	if scenario == "requote" {
		// Close the quote between authorization and delivery, as in the
		// expiry test. No order exists and the existing image draft is empty.
		stopRelay()
		requestJSON(t, client, "POST", path+"/commands", decision, nil, 200)
		require.NoError(t, child.Kill())
		require.NoError(t, gatewaypg.CloseQuotedCreation(t.Context(), env.db, binding.Operation))
		client, base, _ = servePublicApproval(t, env, actor, scope, boundary)
		runs = base + "/sessions/" + session.Id + "/runs"
		failed := waitState(t, client, runs+"/"+accepted.RootRunId, "failed")
		require.NotNil(t, failed.State.Failure)
		require.Equal(t, "operation_not_admitted", (*failed.State.Failure)["code"])
		var orders int64
		require.NoError(t, env.db.Table("ai.request").Where("run_id=?", accepted.RootRunId).Count(&orders).Error)
		require.Zero(t, orders)
		require.Empty(t, bindings())
		require.Zero(t, provider.Sends)
		require.EqualValues(t, 1, calls.Swap(0))
		// A new human request must get a new proposal for that exact graph.
		body["request_id"] = uuid.NewString()
		body["expected_execution_revision"] = failed.State.ExecutionRevision
		decode(t, requestJSON(t, client, "POST", runs, body, nil, 202), &accepted)
		path = runs + "/" + accepted.RootRunId
		repeated := waitState(t, client, path, "waiting_approval")
		next := repeated.State.Proposal
		require.NotNil(t, next)
		require.NotEqual(t, p.ProposalId, next.ProposalId)
		require.NotEqual(t, p.CandidateHash, next.CandidateHash)
		old := binding
		raw, err = json.Marshal(next.Candidate)
		require.NoError(t, err)
		decode(t, raw, &binding)
		require.NotEqual(t, old.Operation, binding.Operation)
		require.Equal(t, old.Board, binding.Board)
		require.Equal(t, old.Node, binding.Node)
		require.Equal(t, old.Revision, binding.Revision)
		requote, err := aigateway.LockPendingCreationQuote(t.Context(), env.db, actor, scope.ProjectID, uuid.MustParse(accepted.RootRunId), binding.Operation, "agent_creation")
		require.NoError(t, err)
		require.Equal(t, description, requote.Quote.FinalPrompt)
		require.Equal(t, old.Node, requote.Source.NodeID)
		require.NoError(t, canvasDB.Table("canvas.mcp_call_receipt").Where("run_id = ? AND document_id = ?", accepted.RootRunId, board).Count(&writes).Error)
		require.Zero(t, writes)
		require.EqualValues(t, 1, notifications.Load())
		require.EqualValues(t, 1, calls.Load())
		require.Empty(t, bindings())
		require.Zero(t, provider.Sends)
		decision = domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: next.AuthorizationRevision, ProposalID: uuid.MustParse(next.ProposalId), CandidateHash: next.CandidateHash}
	}
	requestJSON(t, client, "POST", path+"/commands", decision, nil, 200)
	waitState(t, client, path, "completed")
	require.Equal(t, []gatewaypg.CanvasOperationNode{{NodeID: binding.Node, OperationID: binding.Operation}}, bindings())
	_, err = (aigateway.Creation{Runtime: runtime, CanvasBindings: lifecycle}).Execute(t.Context(), taskruntime.Job{BusinessID: binding.Operation.String()})
	require.NoError(t, err)
	require.NoError(t, runtime.Deliver(t.Context(), binding.Operation))
	require.NoError(t, runtime.Deliver(t.Context(), binding.Operation))
	require.Equal(t, 1, provider.Sends)
	require.Len(t, bindings(), 1)
}
