package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	gatewayapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

type admissionOnlyProvider struct{ t *testing.T }

func (p admissionOnlyProvider) Send(context.Context, gatewayapp.Dispatch, func(json.RawMessage) error) (gateway.Receipt, error) {
	p.t.Error("batch admission contacted a generation provider")
	return gateway.Receipt{}, fmt.Errorf("unexpected dispatch during admission")
}

func publicApprovalEnvironment(t *testing.T) (nodeEnvironment, identity.Principal, domain.Scope) {
	t.Helper()
	env := boundaryEnvironment(t)
	actor, project := agentfixture.CreationProject(t, env.db)
	scope := domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project}
	return env, actor, scope
}

func servePublicApproval(t *testing.T, env nodeEnvironment, actor identity.Principal, scope domain.Scope, boundary *agentwire.Boundary, routes ...func(*gin.RouterGroup)) (*http.Client, string, func()) {
	t.Helper()
	return serveAgentAPI(t, env, scope, boundary, func(g *gin.RouterGroup) {
		g.Use(func(c *gin.Context) { c.Set("principal", actor) })
	}, routes...)
}

func serveAgentAPI(t *testing.T, env nodeEnvironment, scope domain.Scope, boundary *agentwire.Boundary, configure func(*gin.RouterGroup), routes ...func(*gin.RouterGroup)) (*http.Client, string, func()) {
	t.Helper()
	runtimeToken, businessToken := uuid.NewString(), uuid.NewString()
	router := gin.New()
	boundary.BusinessHandler(businessToken).WithCanvasGrantIssuer(boundary.IssueCanvasGrant).Register(router)
	registerChatFixture(router, businessToken, boundary.Store, boundary.Capabilities.Model, env.chatGates...)
	business := httptest.NewServer(router)
	t.Cleanup(business.Close)
	httpOrigin := env.start(t, business.URL, runtimeToken, businessToken)
	client, err := runtimeclient.New(httpOrigin, runtimeToken)
	require.NoError(t, err)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); client.DeliverControls(ctx, boundary.Store, nil) }()
	stopRelay := func() { cancel(); <-done }
	t.Cleanup(stopRelay)
	publicRouter := gin.New()
	group := publicRouter.Group("/api")
	configure(group)
	agenthttp.NewPublicHandler(boundary.Store, boundary.Store, client).WithTurnarounds(boundary).WithShotFields(boundary.ShotFieldDecision).WithShotDrafts(boundary).WithConversationInputs(quotedFixture{fixtureInputs{scope: scope}, client}).WithHistoryProjects(boundary.HistoryProjects).WithCanvasAccess(boundary.CheckCanvas).WithPrivateCanvas(boundary.CreatePersonalCanvas).WithControlStatus(boundary.Store).Register(group)
	agenthttp.RegisterSkillManagement(group, boundary.Store, client.ListBuiltinSkills)
	for _, register := range routes {
		register(group)
	}
	agenthttp.RegisterAdminGovernance(group, httpOrigin, runtimeToken, boundary.Store)
	public := httptest.NewServer(publicRouter)
	t.Cleanup(public.Close)
	return public.Client(), public.URL + "/api/projects/" + scope.ProjectID.String() + "/agent", stopRelay
}

func openPublicApproval(t *testing.T, env nodeEnvironment, actor identity.Principal, scope domain.Scope, boundary *agentwire.Boundary) (*http.Client, string, runtimeclient.SessionView) {
	t.Helper()
	client, base, _ := servePublicApproval(t, env, actor, scope, boundary)
	runs, session := newApprovalSession(t, client, base, scope)
	return client, runs, session
}

func newApprovalSession(t *testing.T, httpClient *http.Client, origin string, scope domain.Scope) (string, runtimeclient.SessionView) {
	t.Helper()
	base := origin + "/sessions"
	var session runtimeclient.SessionView
	params := map[string]any{"request_id": uuid.NewString(), "title": "独立报价清单"}
	if scope.CanvasID != nil {
		params["canvas_id"] = *scope.CanvasID
	}
	decode(t, requestJSON(t, httpClient, http.MethodPost, base, params, nil, http.StatusCreated), &session)
	runs := base + "/" + session.Id + "/runs"
	return runs, session
}

func (in modelInput) call(n int32, tool string, arguments any) (domain.CallResult, error) {
	for _, offered := range in.Tools {
		if strings.TrimPrefix(offered.Name, "glowloom_") != tool {
			continue
		}
		msg, err := json.Marshal(map[string]any{"output": "", "tool_calls": []map[string]any{{"id": fmt.Sprintf("batch-step-%d", n), "name": offered.Name, "arguments": arguments}}, "usage": map[string]int{"input_tokens": 4, "output_tokens": 2}, "stop_reason": "tool_use", "model_key": "boundary-fixture"})
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: msg}, err
	}
	return domain.CallResult{}, fmt.Errorf("missing advertised tool %s", tool)
}

func TestPublicBatchApprovalThroughPiAndControlInbox(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	_, model := agentfixture.FundTextModel(t, env.db, scope, uuid.New())
	runtimeDB := agentfixture.BusinessDatabase(t, env.adminURL)
	prompts := []string{"第一集，青铜铃", "第二集，青铜铃"}
	var turns atomic.Int32
	// The model chooses tools, but can learn the batch ID only from its real MCP receipt.
	boundary := agentwire.NewBoundary(runtimeDB, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		n := turns.Add(1)
		var arguments any
		tool := "operation_batch_quote"
		switch n {
		case 1:
			var items []map[string]any
			for _, prompt := range prompts {
				items = append(items, map[string]any{"model_key": model.Name, "mode": "text_to_text", "prompt": prompt, "params": map[string]int{"max_tokens": 3}, "output_count": 1})
			}
			arguments = map[string]any{"items": items}
		case 2:
			var quote struct {
				BatchID uuid.UUID `json:"batch_id"`
			}
			if err := json.Unmarshal(in.toolResult(), &quote); err != nil {
				return domain.CallResult{}, fmt.Errorf("read batch from model tool receipt: %w", err)
			}
			if quote.BatchID == uuid.Nil {
				return domain.CallResult{}, fmt.Errorf("model tool receipt omitted the batch ID")
			}
			tool = "operation_batch_propose"
			arguments = quote
		default:
			return domain.CallResult{}, fmt.Errorf("model continued after approval handoff")
		}
		return in.call(n, tool, arguments)
	}).WithGateway(&aigateway.Runtime{DB: runtimeDB, Provider: admissionOnlyProvider{t}})
	httpClient, runs, session := openPublicApproval(t, env, actor, scope, boundary)
	var run runtimeclient.AcceptedRun
	create := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "input": boundaryDraft("为两集分别准备生成清单"), "manifest": map[string]any{"model_key": "boundary-fixture", "max_tokens": 256, "max_micros": 10}, "budget_micros": 10000000}
	decode(t, requestJSON(t, httpClient, http.MethodPost, runs, create, nil, http.StatusAccepted), &run)
	endpoint := runs + "/" + run.RootRunId
	waiting := waitState(t, httpClient, endpoint, "waiting_approval").State
	quote := waiting.Proposal
	require.NotNil(t, quote)
	var candidate struct {
		Kind    string
		BatchID uuid.UUID `json:"batch_id"`
		Items   []struct {
			OperationID uuid.UUID `json:"operation_id"`
			Prompt      string    `json:"final_prompt"`
			Quote       int64     `json:"quote_micros"`
		}
	}
	raw, err := json.Marshal(quote.Candidate)
	require.NoError(t, err)
	decode(t, raw, &candidate)
	require.Equal(t, "operation_batch", candidate.Kind)
	require.NotEqual(t, uuid.Nil, candidate.BatchID)
	require.Len(t, candidate.Items, len(prompts))
	require.NotNil(t, quote.QuoteMicros)
	require.EqualValues(t, 600000, *quote.QuoteMicros)
	for i, item := range candidate.Items {
		require.NotEqual(t, uuid.Nil, item.OperationID)
		require.Equal(t, prompts[i], item.Prompt)
		require.EqualValues(t, 300000, item.Quote)
	}
	type reservation struct {
		ID     uuid.UUID
		Amount int64
	}
	readReservations := func() []reservation {
		var rows []reservation
		require.NoError(t, env.db.Raw(`SELECT r.id,h.amount FROM ai.request r JOIN ai.hold h ON h.request_id=r.id JOIN ai.job j ON j.request_id=r.id WHERE r.run_id=?`, run.RootRunId).Scan(&rows).Error)
		return rows
	}
	require.Empty(t, readReservations())
	var initialRequests int64
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", run.RootRunId).Scan(&initialRequests).Error)
	require.Zero(t, initialRequests)
	proposalID, err := uuid.Parse(quote.ProposalId)
	require.NoError(t, err)
	decision := domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: quote.AuthorizationRevision, ProposalID: proposalID, CandidateHash: quote.CandidateHash}
	requestJSON(t, httpClient, http.MethodPost, endpoint+"/commands", decision, nil, http.StatusOK)
	waitState(t, httpClient, endpoint, "completed")
	// A retry is a new request ID. It must not create even an unused Go authorization for this paid order.
	original := readSnapshot(t, httpClient, endpoint)
	retryRequestID := uuid.New()
	retry := cloneMap(create)
	retry["request_id"], retry["retry_of_run_id"] = retryRequestID, run.RootRunId
	retry["expected_execution_revision"], retry["manifest"] = original.State.ExecutionRevision, original.Manifest
	body := requestJSON(t, httpClient, http.MethodPost, runs, retry, nil, http.StatusConflict)
	var refused struct{ Code string }
	decode(t, body, &refused)
	require.Equal(t, "agent_authorization_blocked", refused.Code)
	var retryAdmissions int64
	require.NoError(t, env.db.Raw("SELECT count(*) FROM agent_business.run_authorization WHERE session_id=? AND request_id=?", session.Id, retryRequestID).Scan(&retryAdmissions).Error)
	require.Zero(t, retryAdmissions)

	requestJSON(t, httpClient, http.MethodPost, endpoint+"/commands", decision, nil, http.StatusOK)
	require.Eventually(t, func() bool {
		var state string
		err := env.db.Raw("SELECT delivery_state FROM agent_business.control_decision WHERE root_run_id=? AND request_id=?", run.RootRunId, decision.RequestID).Row().Scan(&state)
		return err == nil && state == "applied"
	}, 10*time.Second, 50*time.Millisecond, "Go outbox must acknowledge the original decision")
	require.ElementsMatch(t, []reservation{{ID: candidate.Items[0].OperationID, Amount: 3}, {ID: candidate.Items[1].OperationID, Amount: 3}}, readReservations())
	var confirmations int64
	require.NoError(t, env.db.Raw("SELECT count(*) FROM agent_business.call_receipt WHERE root_run_id=? AND name='operation_batch_confirm' AND status='completed'", run.RootRunId).Scan(&confirmations).Error)
	require.EqualValues(t, 1, confirmations)
	require.EqualValues(t, 2, turns.Load())
}
