package agentbusiness_test

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestMediaPreferencesReachFrozenQuotesBeforeApproval(t *testing.T) {
	db, b, router, _, original := realCanvasBoundary(t)
	ledger := newCostGateway(t, db, original.Scope, original.RootRunID)
	b.WithGateway(&aigateway.Runtime{DB: db, Provider: unsentBatchProvider{t}})
	publish := func(kind, mode, field string, values ...string) gateway.Model {
		t.Helper()
		m := ledger.model
		m.ID, m.Name, m.Protocol = uuid.New(), kind+"-"+uuid.NewString(), "media"
		m.Capability, m.Modes = kind+".generate", []string{mode}
		m.Price.Output, m.Price.Request = 0, creditMicros
		var options []json.RawMessage
		for _, v := range values {
			raw, err := json.Marshal(v)
			require.NoError(t, err)
			options = append(options, raw)
		}
		m.Parameters = map[string]gateway.Parameter{field: {Type: "string", Enum: options}}
		require.NoError(t, ledger.store.PublishModel(t.Context(), m))
		cfg := catalog.ProviderConfig{AdapterKey: "openrouter", BaseURL: "https://openrouter.ai/api/v1", Region: "overseas", Capabilities: []string{kind}, TimeoutSeconds: 30, ConcurrencyLimit: 1, RateLimitPerMin: 60}
		raw, err := json.Marshal(cfg)
		require.NoError(t, err)
		route := gateway.Route{ID: uuid.New(), ModelID: m.ID, Supplier: uuid.New(), Credential: uuid.New(), Group: uuid.NewString(), Protocol: "media", BaseURL: cfg.BaseURL, UpstreamModel: "fixture", Purchase: m.Price, DriverConfig: raw}
		require.NoError(t, ledger.store.PublishRoute(t.Context(), route, []byte("synthetic"), "fixture", 100, 10000))
		return m
	}
	image := publish("image", "text2image", "quality", "medium", "high")
	video := publish("video", "text2video", "aspect_ratio", "16:9", "9:16")
	selection, err := json.Marshal(map[string]any{"media_preferences": domain.MediaPreferences{Image: domain.MediaPreference{ModelKey: image.Name, ReleaseID: image.ID, Params: map[string]string{"quality": "high"}}, Video: domain.MediaPreference{Params: map[string]string{"aspect_ratio": "9:16"}}}})
	require.NoError(t, err)
	a := domain.Admission{RootRunID: uuid.New(), SessionID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(), ContentHash: domain.Hash(selection), Scope: original.Scope, BudgetMicros: 10 * creditMicros, ModelSelection: selection}
	require.NoError(t, b.Store.AdmitRun(t.Context(), a))
	g, err := b.Store.RegisterGrant(t.Context(), domain.GrantRequest{RootRunID: a.RootRunID, SubmissionID: a.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)

	imageItem := map[string]any{"capability": "image.generate", "mode": "text2image", "model_key": "invented", "prompt": "雨夜街道", "params": map[string]string{"quality": "medium"}}
	videoItem := map[string]any{"capability": "video.generate", "mode": "text2video", "model_key": video.Name, "prompt": "街灯亮起", "params": map[string]string{"aspect_ratio": "16:9"}}
	status, receipt, message := businessToolRequest(t, router, g, "operation_quote", "single", imageItem)
	require.Equal(t, http.StatusOK, status, message)
	var single struct {
		ID uuid.UUID `json:"operation_id"`
	}
	require.NoError(t, json.Unmarshal(receipt.Result, &single))
	call, err := ledger.store.LoadQuote(t.Context(), g.Scope.ScopeID, single.ID)
	require.NoError(t, err)
	var native gateway.MediaInput
	require.NoError(t, json.Unmarshal(call.Raw, &native))
	require.Equal(t, image.ID, call.Model.ID)
	require.Equal(t, "high", native.Params["quality"])
	status, receipt, message = businessToolRequest(t, router, g, "operation_batch_quote", "batch", map[string]any{"items": []any{imageItem, videoItem}})
	require.Equal(t, http.StatusOK, status, message)
	var batch struct {
		ID uuid.UUID `json:"batch_id"`
	}
	require.NoError(t, json.Unmarshal(receipt.Result, &batch))
	status, _, message = businessToolRequest(t, router, g, "operation_batch_confirm", "unapproved", map[string]any{"batch_id": batch.ID})
	require.Equal(t, http.StatusConflict, status, message)
	status, receipt, message = businessToolRequest(t, router, g, "operation_batch_propose", "propose", map[string]any{"batch_id": batch.ID})
	require.Equal(t, http.StatusOK, status, message)
	var proposal domain.Proposal
	require.NoError(t, json.Unmarshal(receipt.Result, &proposal))
	var details struct {
		Items []struct {
			Model  string            `json:"model_key"`
			Params map[string]string `json:"params"`
		} `json:"items"`
	}
	require.NoError(t, json.Unmarshal(proposal.Candidate, &details))
	require.Len(t, details.Items, 2)
	require.Equal(t, image.Name, details.Items[0].Model)
	require.Equal(t, "high", details.Items[0].Params["quality"])
	require.Equal(t, video.Name, details.Items[1].Model)
	require.Equal(t, "9:16", details.Items[1].Params["aspect_ratio"])
	require.Equal(t, 2*creditMicros, proposal.BudgetMicros)
	var count int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", a.RootRunID).Row().Scan(&count))
	require.Zero(t, count)
}
