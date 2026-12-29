package aigateway_test

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	agentapp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	agent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

func TestTextReleaseCrossProcess(t *testing.T) {
	dsn := isolatedGatewayDSN()
	if dsn == "" {
		t.Skip("requires a restricted Gateway role, compiled runtime and Redis")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	t.Cleanup(cancel)
	f := newRelease(t)
	var databaseName string
	require.NoError(t, f.db.Raw("SELECT current_database()").Row().Scan(&databaseName))
	target, err := url.Parse(dsn)
	require.NoError(t, err)
	require.Equal(t, "/"+databaseName, target.Path)
	require.Equal(t, "glowloom_gateway", target.User.Username())
	var calls atomic.Int32
	local := httptest.NewServer(openAIChatFixture(t, &calls, false, "isolated-text-fixture"))
	defer local.Close()
	client := startReleaseAgent(ctx, t, dsn, local.URL)
	defer func() { require.NoError(t, client.Close()) }()
	h := f.router(client)
	rt := &aigateway.Runtime{DB: f.db, AgentGateway: client}
	handlers := map[string]taskruntime.Handler{}
	rt.RegisterWorker(handlers)
	for _, stream := range []bool{false, true} {
		key := uuid.NewString()
		body := f.body("hello", stream)
		if stream {
			body = strings.Replace(body, "max_completion_tokens", "max_tokens", 1)
		}
		w := sdkRequest(ctx, h, chatPath, key, body, f.token)
		require.Equal(t, 200, w.Code, w.Body.String())
		require.Contains(t, w.Body.String(), "local proof")
		if stream {
			require.Equal(t, 1, strings.Count(w.Body.String(), "[DONE]"))
		}
		replay := sdkRequest(ctx, h, chatPath, key, body, f.token)
		require.Equal(t, w.Body.String(), replay.Body.String())
		id := w.Header().Get("X-Glowloom-Request-Id")
		var dispatch, attempt, provider string
		require.NoError(t, f.db.Raw(`select d.id,d.final_attempt_id,a.provider_request_id from agent.gateway_dispatches d join agent.gateway_attempts a on a.id=d.final_attempt_id where d.request_id=? and d.settlement_status='pending'`, id).Row().Scan(&dispatch, &attempt, &provider))
		bad := &agentpb.AcknowledgeSettlementRequest{DispatchID: dispatch, AttemptID: attempt, RequestID: id, ScopeID: f.actor.ScopeID.String(), ModelReleaseID: uuid.NewString(), ProviderRequestID: provider}
		require.ErrorIs(t, client.AcknowledgeSettlement(ctx, bad), domain.ErrConflict)
		for i := 0; i < 2; i++ {
			next, err := handlers[pg.SettlementKind](ctx, taskruntime.Job{BusinessID: id})
			require.NoError(t, err)
			require.True(t, next.IsZero())
		}
		require.ErrorIs(t, client.AcknowledgeSettlement(ctx, &agentpb.AcknowledgeSettlementRequest{
			RequestID: id, ScopeID: f.actor.ScopeID.String(), ModelReleaseID: f.release.String(), ReleasedBeforeSend: true,
		}), domain.ErrConflict)
		bad.ModelReleaseID = f.release.String()
		bad.ProviderRequestID = provider + "changed"
		require.ErrorIs(t, client.AcknowledgeSettlement(ctx, bad), domain.ErrConflict)
		var n int64
		require.NoError(t, f.db.Raw(`SELECT count(*) FROM ai.request r
 JOIN ai.hold h ON h.request_id=r.id AND h.charged=2 AND h.closed
 JOIN ai.attempt a ON a.request_id=r.id AND (a.receipt->>'purchase_micros')::bigint=50750 AND a.receipt->>'supplier_model'='gpt-4o-2024-08-06'
 JOIN agent.gateway_dispatches d ON d.request_id=r.id AND d.freeze_id=r.id AND d.model_release_id=r.release_id
 JOIN agent.gateway_attempts t ON t.dispatch_id=d.id AND t.provider_request_id=a.receipt->>'upstream_id'
 AND t.id=a.id AND d.id=r.id AND d.final_attempt_id=t.id
 WHERE r.id=? AND r.state='settled' AND d.settlement_status='settled' AND d.status='succeeded' AND t.status='succeeded'`, w.Header().Get("X-Glowloom-Request-Id")).Row().Scan(&n))
		require.EqualValues(t, 1, n)
	}
	// Both successful calls occupied the shared rolling minute. Lowering the
	// capacity must reject new purchases even though the local slots are free.
	require.NoError(t, f.db.Exec(`UPDATE ai.channel_credential SET rpm_limit=2 WHERE id=(
 SELECT credential_id FROM ai.model_release WHERE id=?)`, f.release).Error)
	for _, stream := range []bool{false, true} {
		denied := sdkRequest(ctx, h, chatPath, uuid.NewString(), f.body("busy", stream), f.token)
		require.Equal(t, 503, denied.Code, denied.Body.String())
		var closed bool
		require.NoError(t, f.db.Raw(`SELECT r.state='released' AND h.closed AND h.amount=h.released AND h.charged=0
 FROM ai.request r JOIN ai.hold h ON h.request_id=r.id WHERE r.id=?`, denied.Header().Get("X-Glowloom-Request-Id")).Row().Scan(&closed))
		require.True(t, closed)
		id := denied.Header().Get("X-Glowloom-Request-Id")
		require.ErrorIs(t, client.AcknowledgeSettlement(ctx, &agentpb.AcknowledgeSettlementRequest{
			RequestID: id, ScopeID: f.actor.ScopeID.String(), ModelReleaseID: uuid.NewString(), ReleasedBeforeSend: true,
		}), domain.ErrConflict)
		for i := 0; i < 2; i++ {
			next, err := handlers[pg.SettlementKind](ctx, taskruntime.Job{BusinessID: id})
			require.NoError(t, err)
			require.True(t, next.IsZero())
		}
		var resolved bool
		require.NoError(t, f.db.Raw(`SELECT status='failed' AND settlement_status='settled' AND final_attempt_id IS NULL
 FROM agent.gateway_dispatches WHERE request_id=?`, id).Row().Scan(&resolved))
		require.True(t, resolved)
	}
	require.EqualValues(t, 2, calls.Load())
	f.checkLedger(t)
}

func startReleaseAgent(ctx context.Context, t *testing.T, dsn, upstream string) *runtimeclient.GatewayClient {
	t.Helper()
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp4", "127.0.0.1:0")
	require.NoError(t, err)
	address := listener.Addr().String()
	require.NoError(t, listener.Close())
	token := uuid.NewString() + uuid.NewString()
	cmd := exec.CommandContext(ctx, "node", "tests/fixtures/text-release-agent.mjs")
	cmd.Dir = "../../../agent"
	cmd.Env = []string{"TEST_DB=" + dsn, "TEST_REDIS=" + os.Getenv("GLOWLOOM_TEST_GATEWAY_REDIS_URL"), "TEST_TOKEN=" + token, "TEST_ADDRESS=" + address, "TEST_UPSTREAM=" + upstream}
	stdout, err := cmd.StdoutPipe()
	require.NoError(t, err)
	cmd.Stderr = os.Stderr
	require.NoError(t, cmd.Start())
	// Keep the fixture bounded on assertion failures and interrupted RPCs.
	t.Cleanup(func() {
		_ = cmd.Process.Signal(syscall.SIGTERM)
		_ = cmd.Wait()
	})
	scanner := bufio.NewScanner(stdout)
	require.True(t, scanner.Scan(), "Agent did not start. Compile agent/ and check the isolated test URLs")
	require.Equal(t, "ready", scanner.Text())
	client, err := runtimeclient.NewGatewayClient("http://"+address, token)
	require.NoError(t, err)
	return client
}

func openAIChatFixture(t *testing.T, count *atomic.Int32, pi bool, expectedKey string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := count.Add(1)
		var body struct {
			Tools []struct {
				Function struct {
					Name string `json:"name"`
				} `json:"function"`
			} `json:"tools"`
			Messages []struct {
				Role   string `json:"role"`
				CallID string `json:"tool_call_id"`
			} `json:"messages"`
			Parallel *bool  `json:"parallel_tool_calls"`
			Model    string `json:"model"`
			Tier     string `json:"service_tier"`
			Store    *bool  `json:"store"`
			Stream   bool   `json:"stream"`
			Options  struct {
				Usage bool `json:"include_usage"`
			} `json:"stream_options"`
			Temperature *float64        `json:"temperature"`
			TopP        float64         `json:"top_p"`
			Stop        []string        `json:"stop"`
			Max         int             `json:"max_completion_tokens"`
			LegacyMax   json.RawMessage `json:"max_tokens"`
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || r.URL.Path != "/v1/chat/completions" ||
			r.Header.Get("Authorization") != "Bearer "+expectedKey || body.Model != "gpt-4o" ||
			body.Parallel != nil || body.Tier != "default" || body.Store == nil || *body.Store || body.Stream != body.Options.Usage ||
			(!pi && (body.Temperature == nil || *body.Temperature != 0 || body.TopP != 0.9 ||
				!slices.Equal(body.Stop, []string{"STOP"}))) || body.Max != 4096 || body.LegacyMax != nil {
			t.Error("SDK request did not match the reviewed chat contract")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		meta := fmt.Sprintf(`"id":"fixture-%d","model":"gpt-4o-2024-08-06","created":1797831000,"service_tier":"default"`, n)
		const usage = `"usage":{"prompt_tokens":1000,"prompt_tokens_details":{"cached_tokens":200},"completion_tokens":500,"total_tokens":1500}`
		if pi && n > 2 {
			if len(body.Tools) != 1 || body.Tools[0].Function.Name != "read_scene" || !body.Stream {
				t.Error("Pi tool was lost during dispatch")
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if size := len(body.Messages); n == 4 && (size < 2 || body.Messages[size-2].Role != "assistant" || body.Messages[size-1].CallID != "call-scene" || body.Messages[size-1].Role != "tool") {
				t.Error("Pi lost the tool result or the original tool call")
			}
		} else if len(body.Tools) > 0 {
			t.Error("tools on an unrequested call")
		}
		if !body.Stream {
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{%s,"object":"chat.completion","choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"local proof"}}],%s}`, meta, usage)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		parts := []string{
			`"choices":[{"index":0,"delta":{"role":"assistant","content":"local proof"},"finish_reason":null}]`,
			`"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]`,
		}
		if pi && n == 3 {
			parts = []string{
				`"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call-scene","type":"function","function":{"name":"read_scene","arguments":"{"}}]},"finish_reason":null}]`,
				`"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"}"}}]},"finish_reason":null}]`,
				`"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]`,
			}
		}
		for _, part := range append(parts, `"choices":[],`+usage) {
			_, _ = fmt.Fprintf(w, "data: {%s,\"object\":\"chat.completion.chunk\",%s}\n\n", meta, part)
		}
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	})
}

// This direction starts inside Pi. Both the hold and the technical receipt
// cross the real authenticated AgentBusiness boundary.
func TestPiReleaseCrossProcess(t *testing.T) {
	for _, mode := range []string{"single", "rejected", "ambiguous", "remote"} {
		t.Run(mode, func(t *testing.T) { piReleaseScenario(t, mode) })
	}
}

func piReleaseScenario(t *testing.T, mode string) {
	dsn := isolatedGatewayDSN()
	if mode == "remote" {
		if local := isolatedGatewayDSN(); local != "" {
			dsn = local
		}
	}
	if dsn == "" {
		t.Skip("requires an isolated local Agent role, compiled Agent and Redis")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	f := newTextRelease(t, true)
	member, expectedKey, cost := f.release, "isolated-text-fixture", 50750
	if mode != "single" {
		standby, _ := approvedStandby(t, f)
		_, err := f.store.SaveGatewayPolicy(t.Context(), poolPolicy(f, standby))
		require.NoError(t, err)
		member, expectedKey, cost = standby, "isolated-text-standby", 25375
	}
	a := f.actor
	project, run := entrypointProject(t, f.db, a), uuid.New()
	scope, err := json.Marshal(agent.Scope{ActorID: a.ID, OrgID: a.OrgID, ScopeID: a.ScopeID, ProjectID: project})
	require.NoError(t, err)
	selection, err := json.Marshal(map[string]any{"model_key": f.name, "release_id": f.release, "max_tokens": 4096})
	require.NoError(t, err)
	session, request, submission := uuid.New(), uuid.New(), uuid.New()
	require.NoError(t, f.db.Exec(`INSERT INTO agent.service_sessions(id,actor_id,org_id,scope_id,project_id,title,request_id,content_hash)VALUES(?,?,?,?,?,'Pi',?,'fixture')`, session, a.ID, a.OrgID, a.ScopeID, project, request).Error)
	require.NoError(t, f.db.Exec(`INSERT INTO agent.service_runs(id,session_id,request_id,content_hash,goal,manifest,prompt_revisions,submission_id,accepted_revision,status) VALUES(?,?,?,'fixture','Pi','{}','{}',?,1,'running')`, run, session, request, submission).Error)
	require.NoError(t, f.db.Exec(`INSERT INTO agent_business.run_authorization(root_run_id,session_id,submission_id,request_id,content_hash,scope,budget_micros,owner_epoch,model_selection)
 VALUES(?,?,?,?,?,?::jsonb,2000000,1,?::jsonb)`, run, session, submission, request, agent.Hash(selection), string(scope), string(selection)).Error)
	require.NoError(t, f.db.Exec("INSERT INTO ai.budget(scope_id,id,limit_credits) VALUES(?,?,50)", a.ScopeID, run).Error)
	r := &aigateway.Runtime{DB: f.db, Provider: aigateway.NewAgentGatewayProvider(nil, nil, nil).WithChannelKeys(f.catalog)}
	token := uuid.NewString() + uuid.NewString()
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	agenthttp.NewBusinessHandler(nil, agentapp.Capabilities{}, uuid.NewString()).
		WithGatewayCredential(token).
		WithDispatchControlPlane(r.DispatchControlPlane()).
		Register(engine)
	businessSrv := httptest.NewServer(engine)
	defer businessSrv.Close()
	var calls atomic.Int32
	var rejected atomic.Int32
	okHandler := openAIChatFixture(t, &calls, true, expectedKey)
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if mode != "single" && r.Header.Get("Authorization") == "Bearer isolated-text-fixture" {
			rejected.Add(1)
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Retry-After", "60")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, `{"error":{"code":"rate_limit","message":"test"}}`)
			return
		}
		okHandler.ServeHTTP(w, r)
	}))
	defer local.Close()
	binding, err := json.Marshal(map[string]any{"identity": map[string]any{"actorId": a.ID, "orgId": a.OrgID, "scopeId": a.ScopeID, "projectId": project, "runId": run}, "runId": run, "modelKey": f.name})
	require.NoError(t, err)
	cmd := exec.CommandContext(ctx, "node", "tests/fixtures/text-release-agent.mjs")
	cmd.Dir = "../../../agent"
	cmd.Env = []string{"TEST_DB=" + dsn, "TEST_REDIS=" + os.Getenv("GLOWLOOM_TEST_GATEWAY_REDIS_URL"), "TEST_TOKEN=" + token, "TEST_ADDRESS=" + businessSrv.URL, "TEST_UPSTREAM=" + local.URL, "TEST_BUSINESS=" + businessSrv.URL, "TEST_PI=" + string(binding)}
	cmd.Env = append(cmd.Env, "TEST_PI_SCENARIO="+mode)
	if mode == "remote" {
		inspectPiRemote(ctx, t, cmd, f, run, member)
	} else {
		body, err := cmd.CombinedOutput()
		require.NoError(t, err, string(body))
	}
	if mode != "single" {
		require.EqualValues(t, 1, rejected.Load())
	}
	if mode == "ambiguous" {
		require.Zero(t, calls.Load())
		var n int
		require.NoError(t, f.db.Raw(`SELECT count(*) FROM ai.request r JOIN ai.hold h ON h.request_id=r.id
			JOIN ai.attempt a ON a.request_id=r.id JOIN agent.gateway_attempts t ON t.id=a.id
			WHERE r.run_id=? AND r.state='unknown' AND a.state='unknown' AND a.number=1 AND t.status='unknown'
			AND h.amount>0 AND NOT h.closed AND h.charged=0`, run).Row().Scan(&n))
		require.Equal(t, 1, n)
		f.checkLedger(t)
		return
	}
	require.EqualValues(t, 4, calls.Load())
	var n, tools, spent, held int64
	if mode == "remote" {
		require.NoError(t, f.db.Raw(`SELECT count(DISTINCT i.id) FROM agent.gateway_ingress i JOIN agent.gateway_dispatches d ON d.request_id=i.client_request_id
			WHERE d.run_id=? AND i.caller_service='agent' AND i.http_status=200 AND i.outcome='admitted' AND d.strategy='capacity'
			 AND jsonb_array_length(d.routing_decision)>0 AND d.strategy='capacity'`, run).Row().Scan(&n))
		require.EqualValues(t, 4, n)
	}
	if mode == "rejected" || mode == "remote" {
		require.NoError(t, f.db.Raw(`SELECT count(*) FROM ai.request r JOIN ai.attempt a ON a.request_id=r.id
			JOIN ai.gateway_failure_proof fp ON fp.attempt_id=a.id JOIN agent.gateway_attempts t ON t.id=a.id
			JOIN ai.gateway_attempt_history ah ON ah.id=a.id
			WHERE r.run_id=? AND a.number=1 AND fp.kind='rejected' AND fp.reason='provider_rate_limited'
			AND ah.state='rejected' AND t.status='failed' AND a.receipt IS NULL AND a.execution_release_id=r.release_id
			AND EXISTS(SELECT FROM ai.attempt b WHERE b.request_id=r.id AND b.number=2 AND b.credential_id<>a.credential_id)`, run).Row().Scan(&n))
		require.EqualValues(t, 1, n)
	}
	require.NoError(t, f.db.Raw(`SELECT count(*), count(*) FILTER (WHERE q.uses_tools) FROM ai.request r
 JOIN ai.quote_snapshot q ON q.request_id=r.id
 JOIN ai.hold h ON h.request_id=r.id AND h.closed AND h.charged=2 AND h.sale_micros=101500 AND h.amount=h.charged+h.released
 JOIN ai.attempt a ON a.request_id=r.id AND (a.receipt->>'purchase_micros')::bigint=? AND a.execution_release_id=?
 JOIN ai.model_release l ON l.id=a.execution_release_id
 JOIN ai.route_verification v ON v.id=l.verification_id
 JOIN agent.gateway_dispatches d ON d.id=r.id AND d.freeze_id=r.id
 JOIN agent.gateway_attempts t ON t.dispatch_id=d.id AND t.provider_request_id=a.receipt->>'upstream_id'
 AND t.id=a.id AND d.id=r.id AND d.final_attempt_id=t.id
 AND t.channel_id=v.channel_id AND t.route_id=a.route_id AND t.credential_id=a.credential_id
 AND t.lease_id=a.lease_id AND t.purchase_version_id=l.purchase_version_id AND t.member_release_id=l.id
 WHERE r.run_id=? AND r.release_id=? AND r.origin='agent_gateway' AND r.state='settled' AND d.settlement_status='settled'
 AND (SELECT count(*) FROM ai.usage_fact WHERE attempt_id=a.id)=3
 AND (SELECT count(*) FROM ai.charge_line WHERE attempt_id=a.id)=6`, cost, member, run, f.release).Row().Scan(&n, &tools))
	require.EqualValues(t, 4, n)
	require.EqualValues(t, 2, tools)
	require.NoError(t, f.db.Raw("SELECT spent,held FROM ai.budget WHERE id=? AND scope_id=?", run, a.ScopeID).Row().Scan(&spent, &held))
	require.EqualValues(t, 8, spent)
	require.Zero(t, held)
	f.checkLedger(t)
}

// Pause the executor on either side of Pi execution. Use the same Go
// transports as the administration API. The supplier remains loopback only.
func inspectPiRemote(ctx context.Context, t *testing.T, cmd *exec.Cmd, f *releaseFixture, run, member uuid.UUID) {
	t.Helper()
	token := uuid.NewString() + uuid.NewString()
	cmd.Env = append(cmd.Env, "TEST_GATEWAY_CONTROL="+token)
	toNode, err := cmd.StdinPipe()
	require.NoError(t, err)
	fromNode, err := cmd.StdoutPipe()
	require.NoError(t, err)
	cmd.Stderr = os.Stderr
	require.NoError(t, cmd.Start())
	defer func() {
		if cmd.ProcessState == nil {
			_ = cmd.Process.Signal(syscall.SIGTERM)
			_ = cmd.Wait()
		}
	}()
	lines := bufio.NewScanner(fromNode)
	require.True(t, lines.Scan())
	require.True(t, strings.HasPrefix(lines.Text(), "console http://127.0.0.1:"), lines.Text())
	client, err := runtimeclient.NewGatewayClient(strings.TrimPrefix(lines.Text(), "console "), token)
	require.NoError(t, err)
	rt := &aigateway.Runtime{AgentGateway: client}
	draft := poolPolicy(f, member)
	plan, err := f.store.PreviewGatewayPolicy(ctx, draft)
	require.NoError(t, err)
	decision, err := rt.PreviewGateway(ctx, plan, draft.ModelID)
	require.NoError(t, err)
	require.Len(t, decision.Entries, 2)
	require.Equal(t, []string{f.release.String(), member.String()}, decision.Order)
	initial, err := f.store.GatewayTraffic(ctx, pg.GatewayTrafficFilter{RunID: run})
	require.NoError(t, err)
	require.Empty(t, initial.Items)
	_, err = io.WriteString(toNode, "go\n")
	require.NoError(t, err)
	require.True(t, lines.Scan())
	require.Equal(t, "completed", lines.Text())
	page, err := f.store.GatewayTraffic(ctx, pg.GatewayTrafficFilter{RunID: run, ActorID: f.actor.ID, Model: f.name, State: "settled", Limit: 2})
	require.NoError(t, err)
	require.Len(t, page.Items, 2)
	require.True(t, page.HasMore)
	last := page.Items[1]
	require.NotEmpty(t, last.Attempts)
	require.NotNil(t, last.Attempts[0].ChannelID)
	next, err := f.store.GatewayTraffic(ctx, pg.GatewayTrafficFilter{RunID: run, ChannelID: *last.Attempts[0].ChannelID, Before: last.UpdatedAt, BeforeID: last.ID, Limit: 2})
	require.NoError(t, err)
	require.Len(t, next.Items, 2)
	require.False(t, next.HasMore)
	var routed uuid.UUID
	for _, row := range append(page.Items, next.Items...) {
		require.Equal(t, f.actor.ID, *row.ActorID)
		require.Equal(t, f.actor.ScopeID, *row.ScopeID)
		require.Equal(t, run, *row.RunID)
		require.Equal(t, f.release, *row.ReleaseID)
		require.Equal(t, "capacity", row.Strategy)
		require.EqualValues(t, 2, *row.ChargedCredits)
		require.True(t, *row.HoldClosed)
		require.NotEmpty(t, row.Attempts)
		sent := row.Attempts[len(row.Attempts)-1]
		require.Equal(t, member, *sent.MemberReleaseID)
		require.Equal(t, "gpt-4o", sent.TargetModel)
		require.NotEmpty(t, sent.ResponseModel)
		require.NotNil(t, sent.InputTokens)
		require.NotNil(t, sent.PurchaseMicros)
		require.EqualValues(t, 25375, *sent.PurchaseMicros)
		if len(row.Attempts) == 2 {
			require.Equal(t, uuid.Nil, routed)
			routed = row.ID
			require.Equal(t, "rejected", row.Attempts[0].ProofKind)
			require.Equal(t, "provider_rate_limited", row.Attempts[0].FailureCode)
			require.Empty(t, row.Attempts[0].ResponseModel)
		}
	}
	require.NotEqual(t, uuid.Nil, routed)
	summary, err := rt.InspectGateway(ctx, "")
	require.NoError(t, err)
	require.NotEmpty(t, summary.Counts)
	require.Equal(t, decision.Instance, summary.Instance)
	info, err := rt.InspectGateway(ctx, routed.String())
	require.NoError(t, err)
	require.Len(t, info.Dispatches, 1)
	require.Len(t, info.Dispatches[0].Decisions, 2)
	for _, choice := range info.Dispatches[0].Decisions {
		require.NotEmpty(t, choice.Instance)
		require.Equal(t, summary.Instance, choice.Instance)
	}
	require.Len(t, info.Dispatches[0].Attempts, 2)
	require.Len(t, info.Recent, 1)
	require.Equal(t, "agent", info.Recent[0].CallerService)
	require.Equal(t, "capacity", info.Dispatches[0].Strategy)
	require.Equal(t, routed.String(), info.Dispatches[0].FreezeID)
	require.Equal(t, f.release.String(), info.Dispatches[0].Decisions[0].Order[0])
	require.Equal(t, member.String(), info.Dispatches[0].Decisions[1].Order[0])
	_, err = io.WriteString(toNode, "close\n")
	require.NoError(t, err)
	require.NoError(t, cmd.Wait())
}
