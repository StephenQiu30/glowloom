package aigateway_test

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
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
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	workspacehttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/http"
	gatewayhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/http"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// The caller has an integration budget. There is no Agent run or Agent
// HTTP server. The only upstream endpoint in this test is a loopback server.
func isolatedGatewayDSN() string {
	return os.Getenv("GLOWLOOM_TEST_GATEWAY_DATABASE_URL")
}
func startSDKGateway(t *testing.T, f *releaseFixture, upstream string) (*gatewayhttp.Handler, string, *aigateway.Runtime) {
	t.Helper()
	dsn := isolatedGatewayDSN()
	if dsn == "" {
		t.Skip("requires isolated gateway role, compiled Gateway and Redis")
	}
	target, err := url.Parse(dsn)
	require.NoError(t, err)
	require.Equal(t, "127.0.0.1", target.Hostname())
	require.Equal(t, "glowloom_gateway", target.User.Username())
	var name string
	require.NoError(t, f.db.Raw("SELECT current_database()").Row().Scan(&name))
	require.Equal(t, "/"+name, target.Path)
	ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
	t.Cleanup(cancel)
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp4", "127.0.0.1:0")
	require.NoError(t, err)
	address := listener.Addr().String()
	require.NoError(t, listener.Close())
	token, business := uuid.NewString()+uuid.NewString(), uuid.NewString()+uuid.NewString()
	origin := "http://" + address
	client, err := runtimeclient.NewGatewayClient(origin, token)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, client.Close()) })
	provider := aigateway.NewAgentGatewayProvider(client, nil, nil).WithChannelKeys(f.catalog)
	rt := &aigateway.Runtime{DB: f.db, AgentGateway: client, Provider: provider}
	handler := gatewayhttp.New(f.db, f.auth, provider, nil).WithApprovedSDK().WithGatewayConsole(rt)
	engine := gin.New()
	agenthttp.NewBusinessHandler(nil, agentapp.Capabilities{}, uuid.NewString()).WithGatewayCredential(business).WithDispatchControlPlane(rt.DispatchControlPlane()).Register(engine)
	handler.RegisterConsumerAccess(engine, business)
	server := httptest.NewServer(engine)
	t.Cleanup(server.Close)
	cmd := exec.CommandContext(ctx, "node", "tests/fixtures/text-release-agent.mjs")
	cmd.Dir = "../../../agent"
	cmd.Env = []string{"TEST_DB=" + dsn, "TEST_REDIS=" + os.Getenv("GLOWLOOM_TEST_GATEWAY_REDIS_URL"), "TEST_TOKEN=" + business, "TEST_ADDRESS=" + address, "TEST_UPSTREAM=" + upstream, "TEST_BUSINESS=" + server.URL, "TEST_SDK=1", "TEST_GATEWAY_CONTROL=" + token, "TEST_PI_SCENARIO=remote"}
	stdout, err := cmd.StdoutPipe()
	require.NoError(t, err)
	stdin, err := cmd.StdinPipe()
	require.NoError(t, err)
	cmd.Stderr = os.Stderr
	require.NoError(t, cmd.Start())
	t.Cleanup(func() {
		if _, err := io.WriteString(stdin, "close\n"); err != nil {
			_ = cmd.Process.Signal(syscall.SIGTERM)
		}
		_ = stdin.Close()
		_ = cmd.Wait()
	})
	scanner := bufio.NewScanner(stdout)
	require.True(t, scanner.Scan())
	require.Equal(t, "ready", scanner.Text())
	return handler, origin, rt
}

func acknowledgeGatewayOrder(t *testing.T, rt *aigateway.Runtime, id uuid.UUID) {
	t.Helper()
	handlers := map[string]taskruntime.Handler{}
	rt.RegisterWorker(handlers)
	for range 2 {
		next, err := handlers[pg.SettlementKind](t.Context(), taskruntime.Job{BusinessID: id.String()})
		require.NoError(t, err)
		require.True(t, next.IsZero())
	}
	var settled int64
	require.NoError(t, rt.DB.Table("agent.gateway_dispatches").Where("id=? AND settlement_status='settled'", id).Count(&settled).Error)
	require.EqualValues(t, 1, settled)
}

func TestGatewaySDKApproved(t *testing.T) {
	f := newTextRelease(t, false)
	member, key := approvedStandby(t, f)
	ctx := t.Context()
	_, err := f.store.SaveGatewayPolicy(ctx, poolPolicy(f, member))
	require.NoError(t, err)
	var primary, calls atomic.Int32
	okHandler := openAIChatFixture(t, &calls, false, "isolated-text-standby")
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "Bearer isolated-text-fixture" {
			primary.Add(1)
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Retry-After", "60")
			w.WriteHeader(429)
			_, _ = io.WriteString(w, `{"error":{"code":"rate_limit","message":"rejected"}}`)
			return
		}
		okHandler.ServeHTTP(w, r)
	}))
	t.Cleanup(local.Close)
	handler, _, rt := startSDKGateway(t, f, local.URL)
	engine := gin.New()
	handler.RegisterText(engine.Group("/api"))
	for _, stream := range []bool{false, true} {
		id := uuid.NewString()
		body := f.body("sdk", stream)
		w := sdkRequest(ctx, engine, chatPath, id, body, f.token)
		require.Equal(t, 200, w.Code, w.Body.String())
		require.Contains(t, w.Body.String(), "local proof")
		require.Contains(t, w.Body.String(), f.name)
		require.NotContains(t, w.Body.String(), "gpt-4o")
		if stream {
			require.Equal(t, 1, strings.Count(w.Body.String(), "[DONE]"))
		}
		replay := sdkRequest(ctx, engine, chatPath, id, body, f.token)
		require.Equal(t, w.Body.String(), replay.Body.String())
		require.Equal(t, 409, sdkRequest(ctx, engine, chatPath, id, f.body("changed", stream), f.token).Code)
		request, err := uuid.Parse(w.Header().Get("X-Glowloom-Request-Id"))
		require.NoError(t, err)
		result, err := f.store.GatewayTraffic(ctx, pg.GatewayTrafficFilter{RequestID: request})
		require.NoError(t, err)
		require.Len(t, result.Items, 1)
		row := result.Items[0]
		require.NotNil(t, row.GrantID)
		require.Nil(t, row.RunID)
		require.Equal(t, "sdk", row.Origin)
		require.EqualValues(t, 2, *row.ChargedCredits)
		require.Equal(t, "capacity", row.Strategy)
		require.NotEmpty(t, row.Attempts)
		last := row.Attempts[len(row.Attempts)-1]
		require.Equal(t, key.ID, *last.CredentialID)
		require.Equal(t, member, *last.MemberReleaseID)
		require.EqualValues(t, 25375, *last.PurchaseMicros)
		require.Equal(t, "gpt-4o-2024-08-06", last.ResponseModel)
		var n int
		require.NoError(t, f.db.Raw("SELECT count(*) FROM agent.gateway_dispatches WHERE id=? AND run_id IS NULL AND strategy='capacity'", request).Row().Scan(&n))
		require.Equal(t, 1, n)
		acknowledgeGatewayOrder(t, rt, request)
	}
	require.EqualValues(t, 1, primary.Load())
	require.EqualValues(t, 2, calls.Load())
}

func TestGatewayStreamDisconnect(t *testing.T) {
	f := newTextRelease(t, false)
	ctx := t.Context()
	member, _ := approvedStandby(t, f)
	_, err := f.store.SaveGatewayPolicy(ctx, poolPolicy(f, member))
	require.NoError(t, err)
	issued, err := f.store.RegisterConsumer(ctx, pg.RegisterConsumer{
		Name: "partial-stream", OperationKey: uuid.New(), ModelID: f.cmd.ModelID, Budget: 50, Seconds: 600,
	})
	require.NoError(t, err)
	var calls atomic.Int32
	stopped := make(chan struct{}, 2)
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) != 1 {
			w.WriteHeader(http.StatusConflict)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, `data: {"id":"partial","model":"gpt-4o-2024-08-06","created":1797831000,"service_tier":"default","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","content":"one segment"},"finish_reason":null}]}`+"\n\n")
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
			stopped <- struct{}{}
		case <-time.After(15 * time.Second):
			t.Error("upstream did not observe downstream cancellation")
		}
	}))
	t.Cleanup(local.Close)
	_, origin, _ := startSDKGateway(t, f, local.URL)
	read, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(read, http.MethodPost, origin+"/v1/chat/completions", strings.NewReader(f.body("stop now", true)))
	require.NoError(t, err)
	req.Header.Set("Authorization", "Bearer "+issued.Token)
	req.Header.Set("Idempotency-Key", uuid.NewString())
	req.Header.Set("Content-Type", "application/json")
	resp, err := local.Client().Do(req)
	require.NoError(t, err)
	defer func() { _ = resp.Body.Close() }()
	require.Equal(t, http.StatusOK, resp.StatusCode)
	ingress, err := uuid.Parse(resp.Header.Get("X-Gateway-Ingress-Id"))
	require.NoError(t, err)
	request, err := uuid.Parse(resp.Header.Get("X-Glowloom-Request-Id"))
	require.NoError(t, err)
	line, err := bufio.NewReader(resp.Body).ReadString('\n')
	require.NoError(t, err)
	require.Contains(t, line, "one segment")
	cancel()
	select {
	case <-stopped:
	case <-time.After(5 * time.Second):
		t.Fatal("provider connection remained open")
	}
	// A partial reply proves neither the final cost nor that this order was free.
	require.Eventually(t, func() bool {
		var n int
		err := f.db.Raw(`SELECT count(*) FROM ai.request r
			JOIN ai.hold h ON h.request_id=r.id
			JOIN ai.attempt a ON a.request_id=r.id
			JOIN agent.gateway_attempts t ON t.id=a.id
			JOIN agent.gateway_ingress i ON i.client_request_id=r.id
			WHERE i.id=? AND i.http_status=499 AND i.finished_at IS NOT NULL
			  AND r.id=? AND r.state='unknown' AND a.state='unknown' AND a.number=1
			  AND t.status='unknown' AND t.first_content_ms IS NOT NULL
			  AND h.amount>0 AND NOT h.closed AND h.charged=0 AND h.released=0`, ingress, request).Row().Scan(&n)
		return err == nil && n == 1
	}, 6*time.Second, 50*time.Millisecond)
	require.EqualValues(t, 1, calls.Load())
	f.checkLedger(t)
}

func TestGatewayConsumerCrossProcess(t *testing.T) {
	f := newRelease(t)
	ctx := t.Context()
	project := entrypointProject(t, f.db, f.actor)
	var calls atomic.Int32
	local := httptest.NewServer(openAIChatFixture(t, &calls, false, "isolated-text-fixture"))
	t.Cleanup(local.Close)
	handler, origin, rt := startSDKGateway(t, f, local.URL)
	engine := gin.New()
	handler.RegisterText(engine.Group("/api"))
	// A login session carries identity only. The requested space must be
	// resolved from membership before it can own an application.
	actor := f.actor
	actor.ScopeID = uuid.Nil
	session := engine.Group("/api", func(c *gin.Context) { identityhttp.SetPrincipal(c, actor); c.Next() })
	scoped := session.Group("", workspacehttp.RequireCreationScope(scopewire.ProvideRequestScopeAccess(f.db)))
	handler.RegisterWalletAndBilling(session, scoped)
	inScope := func(id uuid.UUID) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Header.Set("X-Creation-Scope", id.String())
			engine.ServeHTTP(w, r)
		})
	}
	workspace := inScope(f.actor.ScopeID)
	cmd := pg.RegisterConsumer{Name: "studio-app", OperationKey: uuid.New(), ModelID: f.cmd.ModelID, ProjectID: &project, Budget: 50, Seconds: 600}
	raw, err := json.Marshal(cmd)
	require.NoError(t, err)
	const path = "admin/gateway/consumers"
	require.Equal(t, 200, sdkRequest(ctx, engine, "admin/gateway/services", "", "", "").Code)
	require.Equal(t, 422, sdkRequest(ctx, engine, path, "", string(raw), "").Code)
	_, _, other := accountFixture(t)
	require.Equal(t, 404, sdkRequest(ctx, inScope(other.ScopeID), path, "", string(raw), "").Code)
	created := sdkRequest(ctx, workspace, path, "", string(raw), "")
	require.Equal(t, 200, created.Code, created.Body.String())
	var issued pg.IssuedConsumer
	require.NoError(t, json.Unmarshal(created.Body.Bytes(), &issued))
	require.NotEmpty(t, issued.Token)
	require.Contains(t, created.Header().Get("Cache-Control"), "no-store")
	require.Equal(t, 409, sdkRequest(ctx, workspace, path, "", string(raw), "").Code)
	require.Equal(t, 401, sdkRequest(ctx, engine, "models", "", "", issued.Token).Code)
	invoke := func(suffix, token, key, body string, status int) (http.Header, string) {
		t.Helper()
		method := http.MethodGet
		if body != "" {
			method = http.MethodPost
		}
		req, err := http.NewRequestWithContext(ctx, method, origin+suffix, strings.NewReader(body))
		require.NoError(t, err)
		req.Header.Set("Authorization", "Bearer "+token)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		resp, err := local.Client().Do(req)
		require.NoError(t, err)
		defer func() { _ = resp.Body.Close() }()
		b, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		require.Equal(t, status, resp.StatusCode, string(b))
		require.NotContains(t, string(b), issued.Token)
		require.NotContains(t, string(b), "isolated-text-fixture")
		require.NotEmpty(t, resp.Header.Get("X-Gateway-Ingress-Id"))
		return resp.Header, string(b)
	}
	const endpoint = "/v1/chat/completions"
	invoke("/v1/models", f.token, "", "", 401)
	invoke(endpoint, issued.Token, "", f.body("missing-key", false), 400)
	_, names := invoke("/v1/models", issued.Token, "", "", 200)
	require.Contains(t, names, f.name)
	require.NotContains(t, names, "gpt-4o")
	require.NotContains(t, names, "credential")
	for _, stream := range []bool{false, true} {
		key := uuid.NewString()
		body := f.body("registered", stream)
		first, b := invoke(endpoint, issued.Token, key, body, 200)
		require.Contains(t, b, "local proof")
		require.Contains(t, b, f.name)
		if stream {
			require.Contains(t, first.Get("Content-Type"), "text/event-stream")
			require.Equal(t, 1, strings.Count(b, "[DONE]"))
		}
		second, repeat := invoke(endpoint, issued.Token, key, body, 200)
		require.Equal(t, b, repeat)
		require.NotEqual(t, first.Get("X-Gateway-Ingress-Id"), second.Get("X-Gateway-Ingress-Id"))
		require.Equal(t, first.Get("X-Glowloom-Request-Id"), second.Get("X-Glowloom-Request-Id"))
		request, err := uuid.Parse(first.Get("X-Glowloom-Request-Id"))
		require.NoError(t, err)
		page, err := f.store.GatewayTraffic(ctx, pg.GatewayTrafficFilter{RequestID: request, GrantID: issued.GrantID})
		require.NoError(t, err)
		require.Len(t, page.Items, 1)
		row := page.Items[0]
		require.Equal(t, cmd.Name, row.ConsumerName)
		require.Nil(t, row.RunID)
		require.NotNil(t, row.ProjectID)
		require.Equal(t, project, *row.ProjectID)
		require.Equal(t, "settled", row.State)
		require.Len(t, row.Attempts, 1)
		require.Equal(t, "gpt-4o", row.Attempts[0].TargetModel)
		require.Equal(t, "gpt-4o-2024-08-06", row.Attempts[0].ResponseModel)
		directory, err := f.store.GatewayDirectory(ctx, f.cmd.ModelID)
		require.NoError(t, err)
		require.NotNil(t, directory.Service.SampleRequest)
		require.Equal(t, request, *directory.Service.SampleRequest)
		require.True(t, directory.Service.SampleFresh)
		require.Equal(t, "receipt", directory.Service.SampleResult)
		require.Eventually(t, func() bool {
			var count int64
			err := f.db.Table("agent.gateway_ingress").Where("client_request_id=? AND caller_service='integration' AND integration_id=? AND http_status=200", request, issued.GrantID).Count(&count).Error
			return err == nil && count == 2
		}, 2*time.Second, 25*time.Millisecond)
		byArrival, err := rt.InspectGateway(ctx, second.Get("X-Gateway-Ingress-Id"))
		require.NoError(t, err)
		require.Len(t, byArrival.Recent, 1)
		require.Equal(t, second.Get("X-Gateway-Ingress-Id"), byArrival.Recent[0].ID)
		require.Len(t, byArrival.Dispatches, 1)
		require.Equal(t, request.String(), byArrival.Dispatches[0].FreezeID)
		require.Len(t, byArrival.Dispatches[0].Attempts, 1)
		sample := byArrival.Dispatches[0].Attempts[0]
		require.Equal(t, row.Attempts[0].ID.String(), sample.ID)
		if stream {
			require.NotNil(t, sample.FirstContentMS)
			require.GreaterOrEqual(t, *sample.FirstContentMS, 0)
		} else {
			require.Nil(t, sample.FirstContentMS)
		}
		acknowledgeGatewayOrder(t, rt, request)
	}
	filter := pg.GatewayTrafficFilter{GrantID: issued.GrantID, Limit: 1, Window: "1h"}
	firstPage, err := f.store.GatewayTraffic(ctx, filter)
	require.NoError(t, err)
	require.Len(t, firstPage.Items, 1)
	require.True(t, firstPage.HasMore)
	require.NotNil(t, firstPage.Summary)
	require.EqualValues(t, 2, firstPage.Summary.Requests)
	require.EqualValues(t, 2, firstPage.Summary.Settled)
	require.EqualValues(t, 4, firstPage.Summary.ChargedCredits)
	require.NotNil(t, firstPage.Summary.SaleMicros)
	require.NotNil(t, firstPage.Summary.PurchaseMicros)
	require.Zero(t, firstPage.Summary.Rerouted)
	filter.Window, filter.Since, filter.Until = "range", firstPage.Summary.Since, firstPage.Summary.Until
	filter.BeforeID, filter.Before = firstPage.Items[0].ID, firstPage.Items[0].UpdatedAt
	lastPage, err := f.store.GatewayTraffic(ctx, filter)
	require.NoError(t, err)
	require.Len(t, lastPage.Items, 1)
	require.NotEqual(t, firstPage.Items[0].ID, lastPage.Items[0].ID)
	require.False(t, lastPage.HasMore)
	require.Equal(t, firstPage.Summary, lastPage.Summary)
	require.Equal(t, 404, sdkRequest(ctx, inScope(other.ScopeID), path, "", "", "").Code)
	listed := sdkRequest(ctx, workspace, path+"?model_id="+f.cmd.ModelID.String(), "", "", "")
	require.Equal(t, 200, listed.Code)
	require.NotContains(t, listed.Body.String(), issued.Token)
	var consumers []pg.GatewayConsumer
	require.NoError(t, json.Unmarshal(listed.Body.Bytes(), &consumers))
	require.Len(t, consumers, 1)
	require.Equal(t, f.actor.ScopeID, consumers[0].ScopeID)
	require.EqualValues(t, 4, consumers[0].Spent)
	require.Zero(t, consumers[0].Held)
	// Decreasing a limit or rotating credentials must not reset the counter.
	const planPath = "admin/gateway/protection"
	app := consumers[0].ApplicationID
	require.NotEqual(t, uuid.Nil, app)
	getImpact := func() gatewayhttp.ConsumerProtection {
		reply := sdkRequest(ctx, workspace, planPath+"/"+app.String(), "", "", "")
		require.Equal(t, 200, reply.Code, reply.Body.String())
		var view gatewayhttp.ConsumerProtection
		require.NoError(t, json.Unmarshal(reply.Body.Bytes(), &view))
		require.True(t, view.Available)
		require.EqualValues(t, 600, view.CallerLimit)
		return view
	}
	require.EqualValues(t, 1, getImpact().Impact.ActiveGrants)
	policy := pg.ConfigureProtection{ApplicationID: app, RPMLimit: 2, TrafficClass: "batch"}
	put := func(body string, code int) {
		t.Helper()
		req := httptest.NewRequestWithContext(ctx, http.MethodPut, "/api/ai/"+planPath, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		workspace.ServeHTTP(w, req)
		require.Equal(t, code, w.Code, w.Body.String())
	}
	save := func(code int) {
		t.Helper()
		body, err := json.Marshal(policy)
		require.NoError(t, err)
		put(string(body), code)
	}
	save(200)
	save(200)
	policy.RPMLimit = 601
	save(400)
	put(`{"global_circuit":true}`, 400)
	require.Equal(t, 2, getImpact().Impact.RPMLimit)
	require.Equal(t, "batch", getImpact().Impact.TrafficClass)
	cmd.OperationKey = uuid.New()
	replacement, err := f.store.RegisterConsumer(ctx, cmd)
	require.NoError(t, err)
	require.NotEqual(t, issued.Token, replacement.Token)
	require.EqualValues(t, 2, getImpact().Impact.ActiveGrants)
	_, secondOrigin, _ := startSDKGateway(t, f, local.URL)
	original := origin
	origin = secondOrigin
	invoke("/v1/models", replacement.Token, "", "", 200)
	headers, _ := invoke("/v1/models", issued.Token, "", "", 429)
	require.NotEmpty(t, headers.Get("Retry-After"))
	ingress, err := uuid.Parse(headers.Get("X-Gateway-Ingress-Id"))
	require.NoError(t, err)
	var rejected int64
	require.NoError(t, f.db.Table("agent.gateway_ingress").Where("id=? AND application_id=? AND effective_rpm=2 AND traffic_class='batch' AND outcome='limited' AND retry_after_seconds>0 AND instance IS NOT NULL", ingress, app).Count(&rejected).Error)
	require.EqualValues(t, 1, rejected)
	health, err := rt.InspectGateway(ctx, "")
	require.NoError(t, err)
	require.True(t, health.JournalAvailable)
	require.NotEmpty(t, health.Protection.LimiterVersion)
	require.NotEmpty(t, health.Protection.BreakerVersion)
	require.NotEmpty(t, health.Protection.ProbeVersion)
	require.NotNil(t, health.Readiness)
	require.True(t, health.Readiness.Ready)
	require.NotEmpty(t, health.Readiness.Checks)
	require.True(t, health.Readiness.ValidUntil.After(health.Readiness.CheckedAt))
	lookup, err := rt.InspectGateway(ctx, ingress.String())
	require.NoError(t, err)
	require.Len(t, lookup.Recent, 1)
	require.Equal(t, ingress.String(), lookup.Recent[0].ID)
	require.NotEqual(t, lookup.Instance, lookup.Recent[0].Instance)
	require.Equal(t, "limited", lookup.Recent[0].Outcome)
	require.NotNil(t, lookup.Recent[0].RetryAfterSeconds)
	require.Empty(t, lookup.Dispatches)
	require.Zero(t, lookup.Pending)
	origin = original
	policy.RPMLimit = 3
	policy.TrafficClass = "interactive"
	save(200)
	invoke("/v1/models", issued.Token, "", "", 429) // rejected attempts also consume the current Fastify counter
	policy.RPMLimit = 5
	save(200)
	var rows int64
	require.NoError(t, f.db.Table("ai.gateway_protection").Where("application_id=?", app).Count(&rows).Error)
	require.EqualValues(t, 1, rows)
	require.Equal(t, 5, getImpact().Impact.RPMLimit)
	invoke("/v1/models", replacement.Token, "", "", 200)
	invoke("/v1/models", issued.Token, "", "", 429)
	require.NoError(t, f.store.RevokeConsumer(ctx, replacement.GrantID))
	req := httptest.NewRequestWithContext(ctx, http.MethodDelete, "/api/ai/"+path+"/"+issued.GrantID.String(), nil)
	w := httptest.NewRecorder()
	workspace.ServeHTTP(w, req)
	require.Equal(t, 204, w.Code)
	invoke("/v1/models", issued.Token, "", "", 401)
	invoke(endpoint, issued.Token, uuid.NewString(), f.body("revoked", false), 401)
	require.EqualValues(t, 2, calls.Load())
}

// heldConsumerBody synchronizes precisely after both admission permits have
// been acquired. Canceling the read exercises the HTTP error exit, without
// authorizing an upstream call or relying on timing sleeps.
type heldConsumerBody struct {
	ctx     context.Context
	started chan struct{}
}

func (b *heldConsumerBody) Read([]byte) (int, error) {
	close(b.started)
	<-b.ctx.Done()
	return 0, b.ctx.Err()
}

func TestGatewayConsumerReservedCapacity(t *testing.T) {
	f := newRelease(t)
	ctx := t.Context()
	project := entrypointProject(t, f.db, f.actor)
	key := uuid.NewString() + uuid.NewString()
	engine := gin.New()
	handler := gatewayhttp.New(f.db, f.auth, nil, nil).WithApprovedSDK().WithConsumerCapacity(4, 1)
	handler.RegisterConsumerAccess(engine, key)
	issue := func(name string) pg.IssuedConsumer {
		t.Helper()
		issued, err := f.store.RegisterConsumer(ctx, pg.RegisterConsumer{Name: name, OperationKey: uuid.New(), ModelID: f.cmd.ModelID, ProjectID: &project, Budget: 50, Seconds: 600})
		require.NoError(t, err)
		return issued
	}
	batch, live := issue("batch"), issue("live")
	consumer, err := pg.ResolveConsumer(ctx, f.db, batch.Token, f.auth)
	require.NoError(t, err)
	_, err = f.store.SaveProtection(ctx, pg.ConfigureProtection{ApplicationID: consumer.ApplicationID, TrafficClass: "batch", RPMLimit: 25}, 50)
	require.NoError(t, err)
	invoke := func(ctx context.Context, app pg.IssuedConsumer, body io.Reader) *httptest.ResponseRecorder {
		method, path := http.MethodPost, "/chat/completions"
		if body == nil {
			method, path = http.MethodGet, "/authorize"
		}
		r := httptest.NewRequestWithContext(ctx, method, "/internal/agent-business/gateway/v2/consumer"+path, body)
		r.Header.Set("Authorization", "Bearer "+key)
		r.Header.Set("X-Agent-Audience", "gateway-business")
		r.Header.Set("X-Glowloom-Integration", app.Token)
		r.Header.Set("Content-Type", "application/json")
		out := httptest.NewRecorder()
		engine.ServeHTTP(out, r)
		return out
	}
	hold := func(app pg.IssuedConsumer) func() {
		t.Helper()
		child, cancel := context.WithTimeout(ctx, 15*time.Second)
		t.Cleanup(cancel)
		body := &heldConsumerBody{ctx: child, started: make(chan struct{})}
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() { done <- invoke(child, app, body) }()
		select {
		case <-body.started:
		case r := <-done:
			t.Fatalf("request not admitted: %d %s", r.Code, r.Body.String())
		case <-child.Done():
			t.Fatal("admission timed out")
		}
		return func() {
			t.Helper()
			cancel()
			select {
			case r := <-done:
				require.Equal(t, 400, r.Code, r.Body.String())
			case <-time.After(3 * time.Second):
				t.Fatal("canceled callback did not terminate")
			}
		}
	}
	first, second, third := hold(batch), hold(batch), hold(batch)
	checkBusy := func(app pg.IssuedConsumer, reason string) {
		t.Helper()
		r := invoke(ctx, app, strings.NewReader("{}"))
		require.Equal(t, http.StatusServiceUnavailable, r.Code)
		require.Contains(t, r.Body.String(), reason)
		require.Equal(t, "false", r.Header().Get("x-should-retry"))
	}
	checkBusy(batch, "batch_capacity_exhausted")
	stream := hold(live)
	checkBusy(live, "gateway_busy")
	require.Equal(t, 200, invoke(ctx, batch, nil).Code)
	require.Equal(t, 200, invoke(ctx, live, nil).Code)
	second()
	second = hold(batch)
	checkBusy(batch, "batch_capacity_exhausted")
	stream()
	checkBusy(batch, "batch_capacity_exhausted")
	stream = hold(live)
	first()
	second()
	third()
	stream()
	require.Equal(t, 400, invoke(ctx, batch, strings.NewReader("{")).Code)
	require.Equal(t, 400, invoke(ctx, live, strings.NewReader("{")).Code)
}
