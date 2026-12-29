package http

import (
	"context"
	"io"
	stdhttp "net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

type sseThrottleStore struct {
	conversationStore
	authCalls atomic.Int32
}

func (s *sseThrottleStore) AuthorizeProject(context.Context, identity.Principal, uuid.UUID, bool) error {
	return nil
}

func (s *sseThrottleStore) ReadAuthority(ctx context.Context, actor identity.Principal, pid, rid uuid.UUID) (domain.Authority, error) {
	s.authCalls.Add(1)
	return s.conversationStore.ReadAuthority(ctx, actor, pid, rid)
}

type blockingSSERuntime struct {
	sseStarted chan struct{}
	releaseSSE chan struct{}
	sseBody    string
}

func (r *blockingSSERuntime) Request(_ context.Context, op string, _ map[string]string, _ url.Values, _ any, _ string) (*stdhttp.Response, error) {
	if op == "subscribeAgentEvents" {
		if r.sseStarted != nil {
			r.sseStarted <- struct{}{}
		}
		if r.releaseSSE != nil {
			<-r.releaseSSE
		}
		return &stdhttp.Response{
			StatusCode: stdhttp.StatusOK,
			Header:     stdhttp.Header{"Content-Type": {"text/event-stream"}},
			Body:       io.NopCloser(strings.NewReader(r.sseBody)),
		}, nil
	}
	return &stdhttp.Response{
		StatusCode: stdhttp.StatusOK,
		Header:     stdhttp.Header{"Content-Type": {"application/json"}},
		Body:       io.NopCloser(strings.NewReader(`{"items":[]}`)),
	}, nil
}

func TestPublicHandlerIsolatesSSEFromRPCSlots(t *testing.T) {
	gin.SetMode(gin.TestMode)
	scope := domain.Scope{ActorID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New(), ProjectID: uuid.New()}
	sid, rid := uuid.New(), uuid.New()
	store := &sseThrottleStore{
		conversationStore: conversationStore{
			authority: domain.Authority{
				Admission: domain.Admission{RootRunID: rid, SessionID: sid, Scope: scope},
			},
		},
	}
	rt := &blockingSSERuntime{
		sseStarted: make(chan struct{}, 2),
		releaseSSE: make(chan struct{}),
		sseBody:    "id: 1:0\nevent: run.completed\ndata: {}\n\n",
	}
	h := NewPublicHandler(store, store, rt)
	h.sseConcurrent = make(chan struct{}, 1) // Tiny SSE pool (1 slot)
	h.concurrent = make(chan struct{}, 2)    // Separate RPC pool (2 slots)

	router := gin.New()
	protected := router.Group("/api", func(c *gin.Context) {
		c.Set("principal", app.Principal(scope))
		c.Next()
	})
	h.Register(protected)

	// 1. Occupy the single SSE slot with an active stream.
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		rec := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), stdhttp.MethodGet, "/api/projects/"+scope.ProjectID.String()+"/agent/sessions/"+sid.String()+"/runs/"+rid.String()+"/events", nil)
		router.ServeHTTP(rec, req)
	}()
	<-rt.sseStarted

	// 2. A second SSE request must hit the SSE concurrency limit (503).
	sseOverflow := httptest.NewRecorder()
	router.ServeHTTP(sseOverflow, httptest.NewRequestWithContext(t.Context(), stdhttp.MethodGet, "/api/projects/"+scope.ProjectID.String()+"/agent/sessions/"+sid.String()+"/runs/"+rid.String()+"/events", nil))
	if sseOverflow.Code != stdhttp.StatusServiceUnavailable {
		t.Fatalf("expected 503 on SSE overflow, got %d %s", sseOverflow.Code, sseOverflow.Body.String())
	}

	// 3. Meanwhile, normal short REST RPCs must NOT be starved by full SSE slots!
	rpcRec := httptest.NewRecorder()
	router.ServeHTTP(rpcRec, httptest.NewRequestWithContext(t.Context(), stdhttp.MethodGet, "/api/projects/"+scope.ProjectID.String()+"/agent/sessions", nil))
	if rpcRec.Code != stdhttp.StatusOK {
		t.Fatalf("expected short REST RPC to succeed while SSE slots are full, got %d %s", rpcRec.Code, rpcRec.Body.String())
	}

	close(rt.releaseSSE)
	wg.Wait()
}

func TestPublicHandlerThrottlesSSEAuthorityChecksAndRechecksTerminal(t *testing.T) {
	gin.SetMode(gin.TestMode)
	scope := domain.Scope{ActorID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New(), ProjectID: uuid.New()}
	sid, rid := uuid.New(), uuid.New()
	store := &sseThrottleStore{
		conversationStore: conversationStore{
			authority: domain.Authority{
				Admission: domain.Admission{RootRunID: rid, SessionID: sid, Scope: scope},
			},
		},
	}
	burst := strings.Join([]string{
		"id: 1:0\nevent: token.delta\ndata: {\"t\":\"a\"}\n\n",
		"id: 2:0\nevent: token.delta\ndata: {\"t\":\"b\"}\n\n",
		"id: 3:0\nevent: tool.started\ndata: {\"n\":\"read\"}\n\n",
		"id: 4:0\nevent: token.delta\ndata: {\"t\":\"c\"}\n\n",
		"id: 5:0\nevent: run.completed\ndata: {\"ok\":true}\n\n",
	}, "")
	rt := &blockingSSERuntime{sseBody: burst}
	h := NewPublicHandler(store, store, rt)
	h.sseAuthCheckInterval = 10 * time.Second

	router := gin.New()
	protected := router.Group("/api", func(c *gin.Context) {
		c.Set("principal", app.Principal(scope))
		c.Next()
	})
	h.Register(protected)

	rec := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(t.Context(), stdhttp.MethodGet, "/api/projects/"+scope.ProjectID.String()+"/agent/sessions/"+sid.String()+"/runs/"+rid.String()+"/events", nil)
	router.ServeHTTP(rec, req)
	if rec.Code != stdhttp.StatusOK {
		t.Fatalf("expected 200 SSE response, got %d %s", rec.Code, rec.Body.String())
	}
	// Without no-transform the Next.js proxy compresses small deltas together
	// and the browser cannot interact with the card until the stream ends.
	if policy := rec.Header().Get("Cache-Control"); !strings.Contains(policy, "no-store") || !strings.Contains(policy, "no-transform") {
		t.Fatalf("events must bypass caches and compression, got %q", policy)
	}
	if got := rec.Header().Get("X-Accel-Buffering"); got != "no" || !rec.Flushed {
		t.Fatalf("events must flush without proxy buffering, got %q, flushed=%v", got, rec.Flushed)
	}
	if !strings.Contains(rec.Body.String(), "event: run.completed") {
		t.Fatalf("missing terminal frame in SSE body: %s", rec.Body.String())
	}
	// Expected ReadAuthority calls: 1 (initial h.authority) + 1 (first frame) + 1 (immediate recheck on run.completed) = 3.
	if got := store.authCalls.Load(); got != 3 {
		t.Fatalf("expected 3 ReadAuthority calls (initial + first frame + terminal), got %d", got)
	}
}

type stubGatewayPlane struct{}

func (stubGatewayPlane) ResolveDispatchPlan(context.Context, *contract.ResolveDispatchPlanRequest) (*contract.ResolveDispatchPlanResponse, error) {
	return &contract.ResolveDispatchPlanResponse{ModelReleaseID: "rel-1", FreezeID: "frz-1"}, nil
}

func (stubGatewayPlane) SettleDispatch(context.Context, *contract.SettleDispatchRequest) (*contract.SettleDispatchResponse, error) {
	return &contract.SettleDispatchResponse{SettlementStatus: "settled"}, nil
}

func TestBusinessHandlerIsolatesGatewayControlPlaneFromToolSlots(t *testing.T) {
	gin.SetMode(gin.TestMode)
	token := strings.Repeat("t", 32)
	h := NewBusinessHandler(nil, app.Capabilities{}, strings.Repeat("b", 32)).WithGatewayCredential(token).WithDispatchControlPlane(stubGatewayPlane{})
	h.concurrent = make(chan struct{}, 1)
	h.gatewayConcurrent = make(chan struct{}, 2)

	// Saturate the tool/business concurrency slot manually.
	h.concurrent <- struct{}{}
	defer func() { <-h.concurrent }()

	router := gin.New()
	h.Register(router)

	// Gateway dispatch-plan must still succeed via its isolated concurrency pool.
	req := httptest.NewRequestWithContext(t.Context(), stdhttp.MethodPost, "/internal/agent-business/gateway/dispatch-plans", strings.NewReader(`{"model_key":"gpt-4o"}`))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Agent-Audience", "gateway-business")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != stdhttp.StatusOK {
		t.Fatalf("expected 200 for gateway dispatch-plan while tool pool is saturated, got %d %s", rec.Code, rec.Body.String())
	}
}
