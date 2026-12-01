package http

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	stdhttp "net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type conversationSessionAuthority struct {
	want identity.Principal
	seen bool
}

func (a *conversationSessionAuthority) check(got identity.Principal) error {
	a.seen = true
	if got != a.want {
		return identity.ErrForbidden
	}
	return nil
}

func (a *conversationSessionAuthority) ReadConversationInput(_ context.Context, actor identity.Principal, _ uuid.UUID, raw json.RawMessage) (json.RawMessage, error) {
	return raw, a.check(actor)
}

func (a *conversationSessionAuthority) UnresolvedConversationRuns(_ context.Context, actor identity.Principal, _, _ uuid.UUID) ([]uuid.UUID, error) {
	return []uuid.UUID{}, a.check(actor)
}

func TestConversationReadsKeepAuthenticatedSession(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, operation := range []string{"getAgentRun", "getCurrentAgentSubmission"} {
		t.Run(operation, func(t *testing.T) {
			actor := identity.Principal{ID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New(), SessionID: uuid.New(), CredentialEpoch: 7, PlatformEpoch: 3}
			scope := domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: uuid.New()}
			authority := &conversationSessionAuthority{want: actor}
			runtime := historyRuntime(func(context.Context, string, map[string]string, url.Values, any, string) (*stdhttp.Response, error) {
				return &stdhttp.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"input":{"plain_text":"hello"}}`))}, nil
			})
			handler := NewPublicHandler(nil, nil, runtime).WithConversationHistory(authority, authority)
			response := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(response)
			c.Request = httptest.NewRequestWithContext(t.Context(), "GET", "/", nil)
			c.Params = gin.Params{{Key: "sid", Value: uuid.NewString()}}
			c.Set("principal", actor)
			handler.proxy(c, operation, scope, nil)
			require.True(t, authority.seen)
			require.Equal(t, 200, response.Code, response.Body.String())
		})
	}
}

func TestCreationRequiresTheRequestedCanvas(t *testing.T) {
	gin.SetMode(gin.TestMode)
	actor := identity.Principal{ID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New()}
	project, canvas := uuid.New(), uuid.New()
	other := uuid.NewString()
	expected := canvas.String()
	for _, tc := range []struct {
		name         string
		selectCanvas bool
		privateID    *uuid.UUID
		privateErr   error
		receipt      *string
		wantCalls    int
		wantStatus   int
		wantCode     string
	}{
		{name: "empty private result", wantStatus: 503, wantCode: "agent_unavailable"},
		{name: "private target unprovisioned", privateErr: domain.ErrPrivateCanvasTargetRequired, wantStatus: 409, wantCode: "agent_private_canvas_target_required"},
		{name: "private created", privateID: &canvas, receipt: &expected, wantCalls: 1, wantStatus: 201},
		{name: "existing selected", selectCanvas: true, receipt: &expected, wantCalls: 1, wantStatus: 201},
		{name: "receipt missing canvas", selectCanvas: true, wantCalls: 1, wantStatus: 503, wantCode: "agent_unavailable"},
		{name: "receipt changed canvas", selectCanvas: true, receipt: &other, wantCalls: 1, wantStatus: 503, wantCode: "agent_unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			runtime := historyRuntime(func(_ context.Context, op string, _ map[string]string, _ url.Values, body any, _ string) (*stdhttp.Response, error) {
				calls++
				require.Equal(t, "createAgentSession", op)
				in := body.(runtimeclient.CreateSessionRequest)
				session := runtimeclient.SessionView{Id: uuid.NewString(), ActorId: in.ActorId, OrgId: in.OrgId, ScopeId: in.ScopeId, ProjectId: in.ProjectId}
				require.Equal(t, &expected, in.CanvasId)
				session.CanvasId = tc.receipt
				raw, err := json.Marshal(session)
				require.NoError(t, err)
				return &stdhttp.Response{StatusCode: 201, Body: io.NopCloser(bytes.NewReader(raw))}, nil
			})
			access := historyProjectAccess(func(context.Context, identity.Principal, uuid.UUID, bool) error { return nil })
			h := NewPublicHandler(nil, access, runtime).WithPrivateCanvas(func(context.Context, identity.Principal, uuid.UUID, uuid.UUID, string) (*uuid.UUID, error) {
				require.False(t, tc.selectCanvas)
				return tc.privateID, tc.privateErr
			}).WithCanvasAccess(func(_ context.Context, _ identity.Principal, projectID, canvasID uuid.UUID) error {
				require.Equal(t, project, projectID)
				require.Equal(t, canvas, canvasID)
				return nil
			})
			router := gin.New()
			router.Use(func(c *gin.Context) { c.Set("principal", actor) })
			h.Register(router.Group("/api"))
			in := CreateRequest{RequestID: uuid.New(), Title: "分镜草稿", CreatePrivateCanvas: true}
			if tc.selectCanvas {
				in.CanvasID = &canvas
			}
			payload, err := json.Marshal(in)
			require.NoError(t, err)
			req := httptest.NewRequestWithContext(t.Context(), stdhttp.MethodPost, "/api/projects/"+project.String()+"/agent/sessions", bytes.NewReader(payload))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			require.Equal(t, tc.wantStatus, rec.Code, rec.Body.String())
			require.Equal(t, tc.wantCalls, calls)
			if tc.wantCode != "" {
				var problem struct{ Code string }
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &problem))
				require.Equal(t, tc.wantCode, problem.Code)
			}
		})
	}
}
