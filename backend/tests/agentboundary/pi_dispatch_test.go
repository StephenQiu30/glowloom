package agentboundary_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

// Route the real Agent gateway to the in-process provider. Only the catalog
// and settlement peer are fixtures. Pi, the dispatch ledger, HTTP streaming,
// actor checks, grants and business receipts run through production code.
type piDispatchFixture struct {
	env                    nodeEnvironment
	origin, token, channel string
}

func (env nodeEnvironment) servePiDispatch(t *testing.T, origin, token string) string {
	return env.serveSplitDispatch(t, origin, token, uuid.NewString())
}

func (env nodeEnvironment) serveSplitDispatch(t *testing.T, origin, token, gateway string) string {
	t.Helper()
	target, err := url.Parse(origin)
	require.NoError(t, err)
	f := &piDispatchFixture{env: env, origin: origin, token: token, channel: uuid.NewString()}
	routes := gin.New()
	agenthttp.NewBusinessHandler(nil, app.Capabilities{}, token).WithGatewayCredential(gateway).WithDispatchControlPlane(f).WithCatalogSkills(f).Register(routes)
	mux := http.NewServeMux()
	mux.Handle("/internal/agent-business/gateway/", routes)
	mux.Handle("/internal/agent-business/catalog/skills", routes)
	mux.Handle("/", httputil.NewSingleHostReverseProxy(target))
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return server.URL
}

func (*piDispatchFixture) ListPublishedCatalogSkills(context.Context, uuid.UUID, string) ([]domain.PublishedSkillRecord, error) {
	return nil, nil
}

func (f *piDispatchFixture) ResolveDispatchPlan(ctx context.Context, req *contract.ResolveDispatchPlanRequest) (*contract.ResolveDispatchPlanResponse, error) {
	id := req.GetIdentity()
	var sessionID string
	row := f.env.db.WithContext(ctx).Raw(`SELECT s.id FROM agent.service_runs r
		JOIN agent.service_sessions s ON s.id=r.session_id
		WHERE r.id=? AND s.actor_id=? AND s.org_id=? AND s.project_id=? AND s.scope_id=? AND s.archived_at IS NULL`,
		req.RunID, id.GetActorID(), id.GetOrgID(), id.GetProjectID(), id.GetScopeID()).Row()
	if err := row.Scan(&sessionID); err != nil || req.ModelKey == "" || req.InputHash == "" {
		return nil, errors.New("fixture scope")
	}
	output := int64(4096)
	if req.MaxOutputTokens > 0 {
		output = min(output, req.MaxOutputTokens)
	}
	return &contract.ResolveDispatchPlanResponse{
		ModelReleaseID: uuid.NewString(), FreezeID: req.DispatchID, DeadlineMs: 30000, MaxOutputTokens: output,
		Candidates: []*contract.GatewayCandidateChannel{{
			ChannelID: f.channel, ProviderID: "local", Protocol: "openai-compatible", BaseURL: f.origin + "/api/ai",
			UpstreamModelID: req.ModelKey, APIKey: f.token, CredentialVersion: "1", PurchaseRevision: "1",
			MaxConcurrency: 8, RpmLimit: 1000, QuotaGroupID: f.channel, AllowPrivateNetwork: true, SupportsStreaming: true,
			ExtraHeaders: map[string]string{
				"X-Agent-Audience": "agent-business", "X-Glowloom-Actor-Id": id.GetActorID(), "X-Glowloom-Org-Id": id.GetOrgID(),
				"X-Glowloom-Scope-Id": id.GetScopeID(), "X-Glowloom-Project-Id": id.GetProjectID(),
				"X-Glowloom-Run-Id": req.RunID, "X-Glowloom-Session-Id": sessionID,
			},
		}},
	}, nil
}
func (f *piDispatchFixture) SettleDispatch(_ context.Context, req *contract.SettleDispatchRequest) (*contract.SettleDispatchResponse, error) {
	if req.ChannelID != f.channel || req.DispatchID == "" || req.AttemptID == "" || req.FreezeID == "" {
		return nil, errors.New("fixture settlement")
	}
	return &contract.SettleDispatchResponse{SettlementStatus: "settled", ReceiptID: uuid.NewString()}, nil
}

func TestPiDispatchHTTPRouting(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/agent-business/tools" {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(upstream.Close)
	token := uuid.NewString()
	origin := (nodeEnvironment{}).servePiDispatch(t, upstream.URL, token)
	headers := map[string]string{"Authorization": "Bearer " + token, "X-Agent-Audience": "agent-business"}
	client := upstream.Client()
	requestJSON(t, client, http.MethodGet, origin+"/internal/agent-business/catalog/skills", nil, nil, http.StatusUnauthorized)
	requestJSON(t, client, http.MethodGet, origin+"/internal/agent-business/catalog/skills", nil, headers, http.StatusOK)
	requestJSON(t, client, http.MethodGet, origin+"/internal/agent-business/tools", nil, headers, http.StatusNoContent)
}
