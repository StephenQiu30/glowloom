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

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

func TestTextReleaseCrossProcess(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_TEXT_AGENT_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires an isolated local Agent role, compiled Agent and Redis")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	t.Cleanup(cancel)
	f := newRelease(t)
	var databaseName string
	require.NoError(t, f.db.Raw("SELECT current_database()").Row().Scan(&databaseName))
	target, err := url.Parse(dsn)
	require.NoError(t, err)
	require.Equal(t, "/"+databaseName, target.Path)
	require.Equal(t, "glowloom_agent", target.User.Username())
	var calls atomic.Int32
	local := httptest.NewServer(openAIChatFixture(t, &calls))
	defer local.Close()
	client := startTextAgent(ctx, t, dsn, local.URL)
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
		bad := &agentpb.AcknowledgeSettlementRequest{DispatchId: dispatch, AttemptId: attempt, RequestId: id, ScopeId: f.actor.ScopeID.String(), ModelReleaseId: uuid.NewString(), ProviderRequestId: provider}
		require.ErrorIs(t, client.AcknowledgeSettlement(ctx, bad), domain.ErrConflict)
		for i := 0; i < 2; i++ {
			next, err := handlers[pg.SettlementKind](ctx, taskruntime.Job{BusinessID: id})
			require.NoError(t, err)
			require.True(t, next.IsZero())
		}
		require.ErrorIs(t, client.AcknowledgeSettlement(ctx, &agentpb.AcknowledgeSettlementRequest{
			RequestId: id, ScopeId: f.actor.ScopeID.String(), ModelReleaseId: f.release.String(), ReleasedBeforeSend: true,
		}), domain.ErrConflict)
		bad.ModelReleaseId = f.release.String()
		bad.ProviderRequestId = provider + "changed"
		require.ErrorIs(t, client.AcknowledgeSettlement(ctx, bad), domain.ErrConflict)
		var n int64
		require.NoError(t, f.db.Raw(`SELECT count(*) FROM ai.request r
 JOIN ai.hold h ON h.request_id=r.id AND h.charged=2 AND h.closed
 JOIN ai.attempt a ON a.request_id=r.id AND (a.receipt->>'purchase_micros')::bigint=50750 AND a.receipt->>'supplier_model'='gpt-4o-2024-08-06'
 JOIN agent.gateway_dispatches d ON d.request_id=r.id AND d.freeze_id=r.id AND d.model_release_id=r.release_id
 JOIN agent.gateway_attempts t ON t.dispatch_id=d.id AND t.provider_request_id=a.receipt->>'upstream_id'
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
			RequestId: id, ScopeId: f.actor.ScopeID.String(), ModelReleaseId: uuid.NewString(), ReleasedBeforeSend: true,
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
}

func startTextAgent(ctx context.Context, t *testing.T, dsn, upstream string) *runtimeclient.GatewayClient {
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
	client, err := runtimeclient.NewGatewayClient("grpc://"+address, token)
	require.NoError(t, err)
	return client
}

func openAIChatFixture(t *testing.T, count *atomic.Int32) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := count.Add(1)
		var body struct {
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
			r.Header.Get("Authorization") != "Bearer isolated-text-fixture" || body.Model != "gpt-4o" ||
			body.Parallel != nil || body.Tier != "default" || body.Store == nil || *body.Store || body.Stream != body.Options.Usage ||
			body.Temperature == nil || *body.Temperature != 0 || body.TopP != 0.9 ||
			!slices.Equal(body.Stop, []string{"STOP"}) || body.Max != 4096 || body.LegacyMax != nil {
			t.Error("SDK request did not match the reviewed chat contract")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		meta := fmt.Sprintf(`"id":"fixture-%d","model":"gpt-4o-2024-08-06","created":1797831000,"service_tier":"default"`, n)
		const usage = `"usage":{"prompt_tokens":1000,"prompt_tokens_details":{"cached_tokens":200},"completion_tokens":500,"total_tokens":1500}`
		if !body.Stream {
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{%s,"object":"chat.completion","choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"local proof"}}],%s}`, meta, usage)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, part := range []string{
			`"choices":[{"index":0,"delta":{"role":"assistant","content":"local proof"},"finish_reason":null}]`,
			`"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]`,
			`"choices":[],` + usage,
		} {
			_, _ = fmt.Fprintf(w, "data: {%s,\"object\":\"chat.completion.chunk\",%s}\n\n", meta, part)
		}
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	})
}
