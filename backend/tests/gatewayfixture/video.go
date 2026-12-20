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
	return VideoBillingModelWithSlots(t, store, 1)
}

// VideoBillingModelWithSlots limits initial reservations on the synthetic route.
func VideoBillingModelWithSlots(t *testing.T, store *pg.Store, slots int) domain.Model {
	t.Helper()
	return billingVideo(t, store, slots, "text2video")
}

// FrameVideoModel publishes a metered route for an explicit pair of endpoints.
func FrameVideoModel(t *testing.T, store *pg.Store) domain.Model {
	t.Helper()
	return billingVideo(t, store, 1, "image2video")
}

// ReferenceVideoModel publishes an isolated video model accepting an image reference.
func ReferenceVideoModel(t *testing.T, store *pg.Store) domain.Model {
	t.Helper()
	return billingVideo(t, store, 1, "omni_reference")
}

func billingVideo(t *testing.T, store *pg.Store, slots int, mode string) domain.Model {
	t.Helper()
	sale := domain.Price{Output: 100000000, Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1"}
	m := domain.Model{ID: uuid.New(), Name: "video-" + uuid.NewString(), Protocol: "media", Capability: "video.generate", Modes: []string{mode}, OutputPolicy: "provider_success_v1", Price: sale, MaxInput: 1, MaxOutput: 100000, PurchaseCap: 6000000,
		Parameters: map[string]domain.Parameter{
			"resolution": {Type: "string", Default: json.RawMessage(`"720p"`)},
			"ratio":      {Type: "string", Default: json.RawMessage(`"16:9"`)},
			"duration":   {Type: "integer"},
		},
	}
	require.NoError(t, json.Unmarshal([]byte(`{"video_metering":`+VideoBillingProfile+`}`), &m))
	if mode == "omni_reference" {
		profile := m.VideoMetering
		profile.ReferenceFloorNumerator = 1
		profile.ReferenceFloorDenominator = 2
		profile.MinReferenceSeconds = 1
		profile.MaxReferenceSeconds = 15
		m.Price.VideoReferenceOutput = sale.Output / 2
	}
	require.NoError(t, store.PublishModel(t.Context(), m))
	spec, ok := catalog.GetAdapterSpec("volcengine_ark")
	require.True(t, ok)
	cfg := catalog.ProviderConfig{AdapterKey: "volcengine_ark", BaseURL: spec.AllowedBaseURL, Region: spec.AllowedRegion, Capabilities: []string{"video"}, TimeoutSeconds: 5, ConcurrencyLimit: slots, RateLimitPerMin: 60}
	raw, err := json.Marshal(cfg)
	require.NoError(t, err)
	purchase := sale
	purchase.Output = 50000000
	if mode == "omni_reference" {
		purchase.VideoReferenceOutput = purchase.Output / 2
	}
	route := domain.Route{ID: uuid.New(), ModelID: m.ID, Supplier: uuid.New(), Credential: uuid.New(), Group: uuid.NewString(), Protocol: m.Protocol, BaseURL: cfg.BaseURL, UpstreamModel: "synthetic-video-sku", Purchase: purchase, DriverConfig: raw}
	require.NoError(t, store.PublishRoute(t.Context(), route, []byte("synthetic"), "fixture", slots, 60))
	return m
}
