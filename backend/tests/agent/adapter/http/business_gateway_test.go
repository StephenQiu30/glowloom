package http_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	agentdomain "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	gwdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

type stubControlPlane struct {
	resolveFn func(context.Context, *contract.ResolveDispatchPlanRequest) (*contract.ResolveDispatchPlanResponse, error)
	settleFn  func(context.Context, *contract.SettleDispatchRequest) (*contract.SettleDispatchResponse, error)
}

func (s stubControlPlane) ResolveDispatchPlan(ctx context.Context, req *contract.ResolveDispatchPlanRequest) (*contract.ResolveDispatchPlanResponse, error) {
	return s.resolveFn(ctx, req)
}

func (s stubControlPlane) SettleDispatch(ctx context.Context, req *contract.SettleDispatchRequest) (*contract.SettleDispatchResponse, error) {
	return s.settleFn(ctx, req)
}

type stubCatalogSkills struct {
	records []agentdomain.PublishedSkillRecord
}

func (s stubCatalogSkills) ListPublishedCatalogSkills(context.Context, uuid.UUID, string) ([]agentdomain.PublishedSkillRecord, error) {
	return s.records, nil
}

func TestBusinessGatewayHTTPRoutes(t *testing.T) {
	gin.SetMode(gin.TestMode)
	token := strings.Repeat("b", 32)
	r := gin.New()

	gatewayToken := strings.Repeat("g", 32)
	h := agenthttp.NewBusinessHandler(nil, application.Capabilities{}, token).WithGatewayCredential(gatewayToken).
		WithDispatchControlPlane(stubControlPlane{
			resolveFn: func(_ context.Context, req *contract.ResolveDispatchPlanRequest) (*contract.ResolveDispatchPlanResponse, error) {
				if req.ModelKey == "forbidden-model" {
					return nil, gwdomain.ErrForbidden
				}
				if req.ModelKey == "empty-wallet" {
					return nil, gwdomain.ErrFunds
				}
				return &contract.ResolveDispatchPlanResponse{
					ModelReleaseID: "rel-1",
					FreezeID:       req.DispatchID,
					Candidates: []*contract.GatewayCandidateChannel{
						{
							ChannelID:         "route-1",
							RouteID:           "route-1",
							CredentialID:      "cred-1",
							Weight:            200,
							CredentialVersion: "cred-1:v1",
							PurchaseRevision:  "1",
						},
					},
				}, nil
			},
			settleFn: func(_ context.Context, req *contract.SettleDispatchRequest) (*contract.SettleDispatchResponse, error) {
				return &contract.SettleDispatchResponse{
					SettlementStatus: "settled",
					ReceiptID:        req.FreezeID,
				}, nil
			},
		}).
		WithCatalogSkills(stubCatalogSkills{
			records: []agentdomain.PublishedSkillRecord{
				{
					SkillID:    uuid.New(),
					Name:       "canvas-writer",
					SourceKind: "project",
					Enabled:    true,
					Body:       "# skill",
				},
				{
					Name:    "disabled-skill",
					Enabled: false,
				},
			},
		}).
		WithDirectCreation(func(_ context.Context, _ *contract.DirectCreationRequest) (*contract.DirectCreationResponse, error) {
			return &contract.DirectCreationResponse{
				StatusCode:  http.StatusCreated,
				PayloadJSON: json.RawMessage(`{"ok":true}`),
			}, nil
		})
	h.Register(r)

	t.Run("rejects unauthorized request", func(t *testing.T) {
		rec := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/internal/agent-business/gateway/dispatch-plans", strings.NewReader(`{}`))
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401, got %d", rec.Code)
		}
	})

	t.Run("resolves dispatch plan and maps gateway errors to HTTP statuses", func(t *testing.T) {
		for _, tc := range []struct {
			modelKey string
			wantCode int
		}{
			{"gpt-4o", http.StatusOK},
			{"forbidden-model", http.StatusForbidden},
			{"empty-wallet", http.StatusPaymentRequired},
		} {
			body, _ := json.Marshal(contract.ResolveDispatchPlanRequest{
				DispatchID: uuid.NewString(),
				ModelKey:   tc.modelKey,
			})
			rec := httptest.NewRecorder()
			req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/internal/agent-business/gateway/dispatch-plans", bytes.NewReader(body))
			req.Header.Set("Authorization", "Bearer "+gatewayToken)
			req.Header.Set("X-Agent-Audience", "gateway-business")
			req.Header.Set("Content-Type", "application/json")
			r.ServeHTTP(rec, req)
			if rec.Code != tc.wantCode {
				t.Fatalf("model %s: expected %d, got %d (%s)", tc.modelKey, tc.wantCode, rec.Code, rec.Body.String())
			}
		}
	})

	t.Run("settles dispatch, lists catalog skills, and executes direct creation over HTTP", func(t *testing.T) {
		settleBody, _ := json.Marshal(contract.SettleDispatchRequest{
			FreezeID: uuid.NewString(),
			Status:   "succeeded",
		})
		rec := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/internal/agent-business/gateway/settlements", bytes.NewReader(settleBody))
		req.Header.Set("Authorization", "Bearer "+gatewayToken)
		req.Header.Set("X-Agent-Audience", "gateway-business")
		req.Header.Set("Content-Type", "application/json")
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("settle expected 200, got %d (%s)", rec.Code, rec.Body.String())
		}

		skillsRec := httptest.NewRecorder()
		skillsReq := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/internal/agent-business/catalog/skills", nil)
		skillsReq.Header.Set("Authorization", "Bearer "+token)
		skillsReq.Header.Set("X-Agent-Audience", "agent-business")
		r.ServeHTTP(skillsRec, skillsReq)
		if skillsRec.Code != http.StatusOK {
			t.Fatalf("skills expected 200, got %d (%s)", skillsRec.Code, skillsRec.Body.String())
		}
		var skillsOut contract.ListProjectSkillsResponse
		if err := json.Unmarshal(skillsRec.Body.Bytes(), &skillsOut); err != nil || len(skillsOut.Skills) != 2 || skillsOut.Skills[1].Body != "" {
			t.Fatalf("unexpected skills payload: %v %s", err, skillsRec.Body.String())
		}

		dcBody, _ := json.Marshal(contract.DirectCreationRequest{
			Action:         contract.DirectCreationQuote,
			IdempotencyKey: "idem-1",
		})
		dcRec := httptest.NewRecorder()
		dcReq := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/internal/agent-business/direct-creations", bytes.NewReader(dcBody))
		dcReq.Header.Set("Authorization", "Bearer "+token)
		dcReq.Header.Set("X-Agent-Audience", "agent-business")
		dcReq.Header.Set("Content-Type", "application/json")
		r.ServeHTTP(dcRec, dcReq)
		if dcRec.Code != http.StatusOK {
			t.Fatalf("direct creation expected 200, got %d (%s)", dcRec.Code, dcRec.Body.String())
		}
	})
}

func TestGatewayBusinessCredentialsAreNotInterchangeable(t *testing.T) {
	agentToken, gatewayToken := strings.Repeat("a", 32), strings.Repeat("g", 32)
	engine := gin.New()
	agenthttp.NewBusinessHandler(nil, application.Capabilities{}, agentToken).WithGatewayCredential(gatewayToken).Register(engine)
	for _, tc := range []struct {
		path, token, audience string
		want                  int
	}{
		{"/gateway/v2/readiness", agentToken, "agent-business", 401},
		{"/gateway/v2/readiness", gatewayToken, "agent-business", 401},
		{"/gateway/v2/readiness", gatewayToken, "gateway-business", 503}, // deliberately absent control plane
		{"/catalog/skills", gatewayToken, "gateway-business", 401},
		{"/catalog/skills", gatewayToken, "agent-business", 401},
		{"/catalog/skills", agentToken, "agent-business", 503},
	} {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/internal/agent-business"+tc.path, nil)
		req.Header.Set("Authorization", "Bearer "+tc.token)
		req.Header.Set("X-Agent-Audience", tc.audience)
		res := httptest.NewRecorder()
		engine.ServeHTTP(res, req)
		if res.Code != tc.want {
			t.Fatalf("unexpected scope for %s and %s: got %d, want %d", tc.path, tc.audience, res.Code, tc.want)
		}
	}
}
