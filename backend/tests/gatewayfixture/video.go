// Package gatewayfixture publishes local test models for gateway integration tests.
package gatewayfixture

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// VideoBillingProfile describes the synthetic model's deterministic usage estimate.
const VideoBillingProfile = `{"resolution":"720p","frames_per_second":24,"pixels_per_token":1024,"geometries":{"16:9":{"width":1280,"height":720}}}`

// VideoBillingModel publishes a metered video model and an isolated test route.
func VideoBillingModel(t *testing.T, store *pg.Store) domain.Model {
	t.Helper()
	sale := domain.Price{Output: 100000000, Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1"}
	m := domain.Model{ID: uuid.New(), Name: "video-" + uuid.NewString(), Protocol: "media", Capability: "video.generate", Modes: []string{"text2video"}, OutputPolicy: "provider_success_v1", Price: sale, MaxInput: 1, MaxOutput: 100000, PurchaseCap: 6000000,
		Parameters: map[string]domain.Parameter{
			"resolution": {Type: "string", Default: json.RawMessage(`"720p"`)},
			"ratio":      {Type: "string", Default: json.RawMessage(`"16:9"`)},
			"duration":   {Type: "integer"},
		},
	}
	require.NoError(t, json.Unmarshal([]byte(`{"video_metering":`+VideoBillingProfile+`}`), &m))
	require.NoError(t, store.PublishModel(t.Context(), m))
	spec, ok := catalog.GetAdapterSpec("volcengine_ark")
	require.True(t, ok)
	cfg := catalog.ProviderConfig{AdapterKey: "volcengine_ark", BaseURL: spec.AllowedBaseURL, Region: spec.AllowedRegion, Capabilities: []string{"video"}, TimeoutSeconds: 5, ConcurrencyLimit: 1, RateLimitPerMin: 60}
	raw, err := json.Marshal(cfg)
	require.NoError(t, err)
	purchase := sale
	purchase.Output = 50000000
	route := domain.Route{ID: uuid.New(), ModelID: m.ID, Supplier: uuid.New(), Credential: uuid.New(), Group: uuid.NewString(), Protocol: m.Protocol, BaseURL: cfg.BaseURL, UpstreamModel: "synthetic-video-sku", Purchase: purchase, DriverConfig: raw}
	require.NoError(t, store.PublishRoute(t.Context(), route, []byte("synthetic"), "fixture", 1, 60))
	return m
}
