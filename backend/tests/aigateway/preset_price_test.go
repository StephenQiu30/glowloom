package aigateway_test

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

type supplierPricePreset struct {
	Key          string            `json:"key"`
	Adapter      string            `json:"adapter"`
	Upstream     string            `json:"upstream"`
	BaseURL      string            `json:"base_url"`
	Snapshot     string            `json:"price_snapshot"`
	ByResolution map[string]string `json:"price_snapshots"`
	Protocols    []string          `json:"protocols"`
	Quick        *struct {
		Resolution string `json:"resolution"`
	} `json:"quick_onboarding"`
}

func TestDirectOpenAITextPresetUsesResponsesProtocol(t *testing.T) {
	_, store, model, actor := fixture(t)
	selected := readPricePreset(t, store, "openai", "gpt-6.1-sol")
	require.Equal(t, []string{"responses"}, selected.Protocols)
	model.ID, model.Name, model.PresetKey = uuid.New(), "native-responses-"+uuid.NewString(), selected.Key
	model.Price, model.PurchaseCap = domain.Price{}, 10_000_000
	model.Tools, model.Stream = false, false
	route := domain.Route{ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(), Group: uuid.NewString(), Protocol: "chat", BaseURL: selected.BaseURL, UpstreamModel: selected.Upstream}
	in := application.PrepareOnboardingInput{Model: model, Onboarding: application.Onboarding{Route: route, Scope: actor.ScopeID, Concurrency: 1, RPM: 4}, ExpectedSnapshot: selected.Snapshot}
	_, err := store.PrepareModelOnboarding(t.Context(), in)
	require.ErrorIs(t, err, domain.ErrInvalid)
	in.Model.Protocol, in.Route.Protocol = "responses", "responses"
	review, err := store.PrepareModelOnboarding(t.Context(), in)
	require.NoError(t, err)
	frozen, err := store.OnboardingWork(t.Context(), review.ID)
	require.NoError(t, err)
	require.Equal(t, "responses", frozen.Model.Protocol)
	require.Equal(t, frozen.Model.Protocol, frozen.Input.Route.Protocol)
}

func readPricePreset(t *testing.T, store *pg.Store, adapter, upstream string) supplierPricePreset {
	t.Helper()
	config, err := store.Configuration(t.Context())
	require.NoError(t, err)
	raw, err := json.Marshal(config["model_presets"])
	require.NoError(t, err)
	var presets []supplierPricePreset
	require.NoError(t, json.Unmarshal(raw, &presets))
	for _, p := range presets {
		if p.Adapter == adapter && p.Upstream == upstream {
			return p
		}
	}
	t.Fatalf("missing supplier preset %s/%s", adapter, upstream)
	return supplierPricePreset{}
}

func TestSupplierSnapshotBindsEndpointCurrencyAndExactRate(t *testing.T) {
	db, _, model, actor := fixture(t)
	ctx := t.Context()
	tx := db.Begin()
	require.NoError(t, tx.Error)
	t.Cleanup(func() { require.NoError(t, tx.Rollback().Error) })
	store := pg.New(tx, actor, fixtureAuthority)
	const adapter, upstream = "openrouter", "anthropic/claude-opus-4.6"
	const rule = `{"input_micros_per_1k":1000.00000,"output_micros_per_1k":1600,"cached_input_micros_per_1k":0}`
	require.NoError(t, tx.Exec(`UPDATE catalog.model_price_preset SET rule=?::jsonb,official_price=jsonb_set(official_price,'{input_cache_write}','"0.00000025"') WHERE adapter_key=? AND provider_model_id=?`, rule, adapter, upstream).Error)
	selected := readPricePreset(t, store, adapter, upstream)
	require.Len(t, selected.Snapshot, 64)
	model.ID, model.Name, model.PresetKey = uuid.New(), "snapshot-"+uuid.NewString(), selected.Key
	model.Price = domain.Price{}
	model.PurchaseCap = 10_000_000
	model.Tools, model.Stream = false, false
	route := domain.Route{ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(), Group: uuid.NewString(), Protocol: model.Protocol, BaseURL: "https://custom.example/v1", UpstreamModel: upstream}
	in := application.PrepareOnboardingInput{Model: model, Onboarding: application.Onboarding{Route: route, Scope: actor.ScopeID, Concurrency: 1, RPM: 4}, ExpectedSnapshot: selected.Snapshot}
	_, err := store.PrepareModelOnboarding(ctx, in)
	require.ErrorIs(t, err, domain.ErrInvalid)
	in.Route.BaseURL = selected.BaseURL
	review, err := store.PrepareModelOnboarding(ctx, in)
	require.NoError(t, err)
	saved, err := store.OnboardingWork(ctx, review.ID)
	require.NoError(t, err)
	require.Equal(t, selected.Snapshot, saved.Model.Price.Source.Snapshot)
	require.Equal(t, "1", saved.Model.Price.Multiplier)
	require.Zero(t, saved.Model.Price.CacheRead)
	require.EqualValues(t, 250000, saved.Model.Price.CacheWrite)
	require.EqualValues(t, 1_000_000, saved.Model.Price.Input)
	require.NoError(t, tx.Exec(`UPDATE catalog.currency_conversion_reference SET rate_to_cny=rate_to_cny+1 WHERE currency='USD'`).Error)
	require.NotEqual(t, selected.Snapshot, readPricePreset(t, store, adapter, upstream).Snapshot)
	require.NoError(t, tx.Exec(`UPDATE catalog.model_price_preset SET executable_until=CURRENT_DATE-1 WHERE adapter_key=? AND provider_model_id=?`, adapter, upstream).Error)
	require.Empty(t, readPricePreset(t, store, adapter, upstream).Snapshot)
	require.NoError(t, tx.Exec(`UPDATE catalog.model_price_preset SET executable_until=NULL WHERE adapter_key=? AND provider_model_id=?`, adapter, upstream).Error)
	require.NoError(t, tx.Exec(`UPDATE catalog.currency_conversion_reference SET observed_on=observed_on+36500 WHERE currency='USD'`).Error)
	require.Empty(t, readPricePreset(t, store, adapter, upstream).Snapshot)
}

func TestSeedanceSupplierSnapshotsAreSpecificToThePublishedVideoResolution(t *testing.T) {
	_, store, _, _ := fixture(t)
	p := readPricePreset(t, store, "volcengine_ark", "doubao-seedance-2-0-260128")
	require.NotNil(t, p.Quick)
	require.Len(t, p.Snapshot, 64)
	require.Equal(t, p.Snapshot, p.ByResolution[p.Quick.Resolution])
	require.NotEmpty(t, p.ByResolution["1080p"])
	require.NotEqual(t, p.Snapshot, p.ByResolution["1080p"])
	require.NotContains(t, p.ByResolution, "8k")
}

func TestDirectDeepSeekPresetsShareReviewedCalendar(t *testing.T) {
	db, _, _, _ := fixture(t)
	var rows []struct{ Upstream, Schedule, Gateway, Official, Until string }
	require.NoError(t, db.Raw(`SELECT provider_model_id AS upstream, rule->>'time_pricing' AS schedule,
        gateway_text_tariff->>'schedule' AS gateway, official_price->>'schedule' AS official, executable_until::text AS until
        FROM catalog.model_price_preset WHERE adapter_key='deepseek' AND provider_model_id IN ('deepseek-flash','deepseek-v4-pro')`).Scan(&rows).Error)
	require.Len(t, rows, 2)
	for _, row := range rows {
		require.Equal(t, catalog.DeepSeekCNThrough2027, row.Schedule, row.Upstream)
		require.Equal(t, row.Schedule, row.Gateway, row.Upstream)
		require.Equal(t, row.Schedule, row.Official, row.Upstream)
		require.Equal(t, "2028-01-01", row.Until, row.Upstream)
	}
}
