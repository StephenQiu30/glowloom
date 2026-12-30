package aigateway_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	gatewayhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/http"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

type observedConsole struct {
	inspections, previews int
	id                    string
}

func (o *observedConsole) InspectGateway(_ context.Context, id string) (contract.GatewayInspection, error) {
	o.inspections++
	o.id = id
	return contract.GatewayInspection{Instance: "observed"}, nil
}
func (o *observedConsole) PreviewGateway(_ context.Context, p pg.AgentDispatchPlan, seed uuid.UUID) (contract.GatewayDecision, error) {
	o.previews++
	out := contract.GatewayDecision{ObservedAt: time.Now(), Instance: seed.String()}
	for _, m := range p.Candidates {
		out.Order = append(out.Order, m.MemberReleaseID.String())
	}
	return out, nil
}

func TestGatewayConsoleRetryConcurrentSessionActivity(t *testing.T) {
	f := newRelease(t)
	ctx := t.Context()
	checkSessionSnapshotReads(t, f.db, f.actor, []sessionSnapshotRead{
		{"traffic", func(store *pg.Store) error {
			_, err := store.GatewayTraffic(ctx, pg.GatewayTrafficFilter{Window: "1h", ActorID: f.actor.ID})
			return err
		}},
		{"directory", func(store *pg.Store) error {
			_, err := store.GatewayDirectory(ctx, f.cmd.ModelID)
			return err
		}},
	})
}

func TestGatewayConsoleAdmin(t *testing.T) {
	f := newTextRelease(t, true)
	key := addPoolCredential(t, f, uuid.NewString())
	inspector := &observedConsole{}
	engine := gin.New()
	session := engine.Group("/api", func(c *gin.Context) { identityhttp.SetPrincipal(c, f.actor); c.Next() })
	checks := 0
	gatewayhttp.New(f.db, f.auth, nil, nil, gatewayhttp.KeyVerification{MACKey: testProviderKeyMAC(t), Channel: func(_ context.Context, r domain.Route) ([]string, error) {
		checks++
		return []string{r.UpstreamModel}, nil
	}}).WithGatewayConsole(inspector).RegisterWalletAndBilling(session, session)
	send := func(path string, in any, status int, out any) string {
		t.Helper()
		data := ""
		method := http.MethodGet
		if in != nil {
			method = http.MethodPost
			if path == "policies" || path == "execution-limit" {
				method = http.MethodPut
			}
			raw, err := json.Marshal(in)
			require.NoError(t, err)
			data = string(raw)
		}
		req := httptest.NewRequestWithContext(t.Context(), method, "/api/ai/admin/gateway/"+path, strings.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)
		require.Equal(t, status, w.Code, w.Body.String())
		require.Contains(t, w.Header().Get("Cache-Control"), "no-store")
		for _, s := range []string{"isolated-text-standby", "key_fingerprint", "base_url", "ciphertext", "pending_report", "input_hash", "idempotency_key"} {
			require.NotContains(t, w.Body.String(), s)
		}
		if out != nil {
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), out))
		}
		return w.Body.String()
	}
	send("execution-limit", contract.GatewayExecutionLimit{}, 400, nil)
	send("execution-limit", contract.GatewayExecutionLimit{RPM: 1000001}, 400, nil)
	var ack contract.GatewayExecutionLimit
	send("execution-limit", contract.GatewayExecutionLimit{RPM: 120}, 200, &ack)
	require.Equal(t, 120, ack.RPM)
	var services []pg.GatewayService
	require.Contains(t, send("services", nil, 200, &services), f.name)
	var directory pg.GatewayDirectory
	path := "services/" + f.cmd.ModelID.String()
	send(path, nil, 200, &directory)
	require.Equal(t, f.cmd.ModelID, directory.Service.ModelID)
	require.Len(t, directory.Reviewed, 1)
	require.True(t, directory.Reviewed[0].Eligible)
	require.Len(t, directory.Options, 2)
	require.Empty(t, directory.Members)
	require.False(t, directory.Service.Configured)
	send("services/fake", nil, 400, nil)
	send("members/review", map[string]string{"api_key": "reject"}, 400, nil)
	var reviewed pg.GatewayMemberReview
	review := pg.ReviewGatewayMember{OperationKey: uuid.New(), ModelID: f.cmd.ModelID, RouteID: directory.Reviewed[0].RouteID, CredentialID: key.ID, Reason: "独立核验"}
	send("members/review", review, 200, &reviewed)
	send("members/review", review, 200, nil)
	require.Equal(t, 1, checks)
	var decision contract.GatewayDecision
	cmd := poolPolicy(f, reviewed.MemberReleaseID)
	send("policies/preview", cmd, 200, &decision)
	require.ElementsMatch(t, []string{f.release.String(), reviewed.MemberReleaseID.String()}, decision.Order)
	var n int64
	require.NoError(t, f.db.Table("ai.request").Where("release_id=?", f.release).Count(&n).Error)
	require.Zero(t, n)
	require.NoError(t, f.db.Table("ai.gateway_policy").Where("release_id=?", f.release).Count(&n).Error)
	require.Zero(t, n)
	var result pg.GatewayPolicy
	send("policies", cmd, 200, &result)
	require.Equal(t, "capacity", result.Strategy)
	send("policies", cmd, 200, nil)
	send("policies/preview", cmd, 200, nil)
	send(path, nil, 200, &directory)
	require.Equal(t, cmd.Members, directory.Members)
	require.True(t, directory.Service.Configured)
	cmd.Strategy = "priority"
	cmd.MaxAttempts = 1
	cmd.Members = cmd.Members[1:]
	send("policies", cmd, 200, nil)
	send(path, nil, 200, &directory)
	require.Equal(t, cmd.Members, directory.Members)
	require.Equal(t, "priority", directory.Service.Strategy)
	require.NoError(t, f.db.Table("ai.gateway_policy").Where("model_id=?", f.cmd.ModelID).Count(&n).Error)
	require.EqualValues(t, 1, n)
	require.NoError(t, f.db.Table("ai.gateway_policy_member").Where("release_id=?", f.release).Count(&n).Error)
	require.EqualValues(t, 1, n)
	// A quota-group change invalidates the existing verification. Rechecking
	// must make the usable credential selectable without changing live traffic.
	require.NoError(t, f.db.Table("ai.channel_credential").Where("id=?", key.ID).Update("quota_group", uuid.NewString()).Error)
	review.OperationKey = uuid.New()
	var refreshed pg.GatewayMemberReview
	send("members/review", review, 200, &refreshed)
	require.Equal(t, 2, checks)
	send(path, nil, 200, &directory)
	require.Equal(t, cmd.Members, directory.Members)
	visible := map[uuid.UUID]bool{}
	for _, option := range directory.Reviewed {
		visible[option.MemberReleaseID] = option.Eligible
	}
	require.Len(t, directory.Reviewed, 2)
	require.NotContains(t, visible, reviewed.MemberReleaseID)
	require.True(t, visible[refreshed.MemberReleaseID])
	cmd.Members[0].MemberReleaseID = refreshed.MemberReleaseID
	send("policies", cmd, 200, nil)
	send(path, nil, 200, &directory)
	require.Equal(t, cmd.Members, directory.Members)
	require.Len(t, directory.Reviewed, 2)
	send("traffic?limit=-1", nil, 400, nil)
	send("traffic?window=forever", nil, 400, nil)
	send("traffic?window=range", nil, 400, nil)
	send("traffic?window=5m&since=2026-01-01T00:00:00Z", nil, 400, nil)
	send("traffic?window=range&since=2026-01-01T00:00:00Z&until=2026-01-03T00:00:00Z", nil, 400, nil)
	var window pg.GatewayTrafficPage
	send("traffic?window=5m&request_id="+uuid.NewString(), nil, 200, &window)
	require.NotNil(t, window.Summary)
	require.Zero(t, window.Summary.Requests)
	require.False(t, window.Summary.Since.IsZero())
	require.True(t, window.Summary.Until.After(window.Summary.Since))
	send("traffic?before_id="+uuid.NewString(), nil, 400, nil)
	send("traffic?actor_id=bad", nil, 400, nil)
	send("traffic?model=a&model=b", nil, 400, nil)
	send("traffic?since=invalid", nil, 400, nil)
	send("traffic?scope_id="+uuid.NewString(), nil, 200, nil)
	send("diagnostics?request_id=bad", nil, 400, nil)
	send("diagnostics?request_id="+reviewed.OperationKey.String(), nil, 200, nil)
	require.Equal(t, reviewed.OperationKey.String(), inspector.id)
	require.NoError(t, f.db.Exec(`UPDATE identity."user" SET platform_epoch=platform_epoch+1 WHERE id=?`, f.actor.ID).Error)
	for _, endpoint := range []string{"services", path, "traffic", "diagnostics"} {
		send(endpoint, nil, 403, nil)
	}
	send("execution-limit", contract.GatewayExecutionLimit{RPM: 60}, 403, nil)
	send("policies/preview", cmd, 403, nil)
	send("policies", cmd, 403, nil)
	send("members/review", review, 403, nil)
	require.Equal(t, 2, checks)
	require.Equal(t, 2, inspector.previews)
	require.Equal(t, 1, inspector.inspections)
}

func (o *observedConsole) SetExecutionLimit(_ context.Context, cmd contract.GatewayExecutionLimit) error {
	return nil
}

func TestGatewayConsoleCountsSwitchedRequestOnce(t *testing.T) {
	_, store, model, actor := fixture(t)
	ctx := t.Context()
	c := call(t, model, actor)
	first, err := store.Admit(ctx, c)
	require.NoError(t, err)
	next, err := store.Backup(ctx, first)
	require.NoError(t, err)
	usage := domain.Usage{Input: 100, Output: 20}
	cost, err := next.Route.Purchase.Cost(usage)
	require.NoError(t, err)
	require.NoError(t, store.SaveReceipt(ctx, c.ID, next.Attempt, domain.Receipt{Body: json.RawMessage(`{}`), Usage: usage, PurchaseMicros: cost}))
	_, err = store.Settle(ctx, c.ID)
	require.NoError(t, err)
	page, err := store.GatewayTraffic(ctx, pg.GatewayTrafficFilter{Window: "5m", RequestID: c.ID})
	require.NoError(t, err)
	require.NotNil(t, page.Summary)
	require.EqualValues(t, 1, page.Summary.Requests)
	require.EqualValues(t, 1, page.Summary.Rerouted)
	require.EqualValues(t, 1, page.Summary.Switched)
	require.EqualValues(t, 1, page.Summary.Recovered)
	require.Nil(t, page.Summary.P95MS)
}
