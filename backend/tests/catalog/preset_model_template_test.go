package catalog_test

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/tests/catalogfixture"

	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/presetvalidation"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
)

func presetTextTemplate() domain.PresetModelTemplate {
	return domain.PresetModelTemplate{Key: "text", Name: "审核过的文本模型", Capability: "text.generate", ProviderModelID: "fixture/text", Modes: []string{"text_to_text"}, Limits: json.RawMessage(`{"max_outputs":1}`), ParamSchema: json.RawMessage(`[]`), ExpectedMaxMS: 60000,
		Price:        domain.PresetModelPrice{SourceURL: "https://example.invalid/prices", ReviewedAt: priceReviewedFixtureTime(), Unit: domain.PricePerRequest, Rule: json.RawMessage(`{"base_micros":10}`), Currency: "CNY"},
		UpstreamCost: domain.PresetModelCost{Currency: "CNY", MaxMicros: 20, Source: "fixture reviewed price", ReviewedAt: time.Date(2026, 10, 18, 0, 0, 0, 0, time.UTC)}}
}
func TestPresetModelTemplatesArePortableAndProtocolBound(t *testing.T) {
	doc := domain.PresetDocument{SchemaVersion: 1, Name: "OpenRouter", Config: catalogfixture.BuiltinPresets()[1].Config, ModelTemplates: []domain.PresetModelTemplate{presetTextTemplate()}}
	require.NoError(t, doc.Validate())
	encoded, err := json.Marshal(doc)
	require.NoError(t, err)
	parsed, err := domain.ParsePreset(encoded)
	require.NoError(t, err)
	require.Len(t, parsed.ModelTemplates, 1)
	require.NotContains(t, string(encoded), "credential_id")
	doc.Config = catalogfixture.BuiltinPresets()[0].Config
	require.NoError(t, doc.Validate(), "expanded Ark preset accepts text")
	doc.Config.Capabilities = []string{"video"}
	require.Error(t, doc.Validate(), "historical video-only config must reject text")
	doc.Config = catalogfixture.BuiltinPresets()[1].Config
	doc.ModelTemplates = append(doc.ModelTemplates, doc.ModelTemplates[0])
	require.Error(t, doc.Validate(), "duplicate model template keys")
	doc.ModelTemplates = doc.ModelTemplates[:1]
	doc.ModelTemplates[0].Price.Currency = "UNKNOWN"
	require.Error(t, doc.Validate())
}

func TestPresetTemplatesRejectSecretsAndInvalidPriceRules(t *testing.T) {
	doc := domain.PresetDocument{SchemaVersion: 1, Name: "OpenRouter", Config: catalogfixture.BuiltinPresets()[1].Config, ModelTemplates: []domain.PresetModelTemplate{presetTextTemplate()}}
	encoded, err := json.Marshal(doc)
	require.NoError(t, err)
	var raw map[string]any
	require.NoError(t, json.Unmarshal(encoded, &raw))
	template := raw["model_templates"].([]any)[0].(map[string]any)
	template["api_key"] = "synthetic-secret"
	secretJSON, err := json.Marshal(raw)
	require.NoError(t, err)
	_, err = domain.ParsePreset(secretJSON)
	require.Error(t, err)
	doc.ModelTemplates[0].Price.Rule = json.RawMessage(`{"api_key":"synthetic-secret"}`)
	require.ErrorIs(t, presetvalidation.Validate(doc), domain.ErrInvalidPreset)
	doc.ModelTemplates[0] = presetTextTemplate()
	doc.ModelTemplates[0].ParamSchema = json.RawMessage(`[{"field":"api_key","label":"Key","component":"input","type":"string","default":"synthetic-secret"}]`)
	require.ErrorIs(t, presetvalidation.Validate(doc), domain.ErrInvalidPreset)
	doc.ModelTemplates[0] = presetTextTemplate()
	doc.ModelTemplates[0].Limits = json.RawMessage(`{"max_outputs":2}`)
	require.ErrorIs(t, doc.Validate(), domain.ErrInvalidPreset)
}

func TestModelCatalogForPresetDynamicallyIncludesAdminTemplates(t *testing.T) {
	doc := domain.PresetDocument{
		SchemaVersion: 1,
		Name:          "Dynamic Custom Preset",
		Config:        catalogfixture.BuiltinPresets()[1].Config, // OpenRouter
		ModelTemplates: []domain.PresetModelTemplate{
			{
				Key:             "admin-custom-model",
				Name:            "Admin Managed Claude 5.5",
				Capability:      "text.generate",
				ProviderModelID: "anthropic/claude-sonnet-5.5",
				Modes:           []string{"text_to_text"},
				Limits:          json.RawMessage(`{"max_outputs":1}`),
				ParamSchema:     json.RawMessage(`[]`),
				ExpectedMaxMS:   60000,
				Price:           domain.PresetModelPrice{Unit: domain.PricePer1KTokens, Rule: json.RawMessage(`{"amount":10}`), Currency: "CNY"},
				UpstreamCost:    domain.PresetModelCost{Currency: "USD", MaxMicros: 20000, Source: "https://openrouter.ai/models", ReviewedAt: time.Date(2026, 11, 2, 0, 0, 0, 0, time.UTC)},
			},
		},
	}
	catalog := catalogfixture.ModelCatalogForPreset(doc)
	require.NotEmpty(t, catalog.Models)
	var found bool
	for _, m := range catalog.Models {
		if m.Key == "admin-custom-model" {
			found = true
			require.Equal(t, "Admin Managed Claude 5.5", m.DisplayName)
			require.Equal(t, "anthropic/claude-sonnet-5.5", m.ProviderModelID)
			require.Equal(t, "text.generate", m.Capability)
			require.Equal(t, "unknown", m.Lifecycle)
			break
		}
	}
	require.True(t, found, "catalog must dynamically expose administrator-configured model templates")
}

func TestOpenRouterCandidatesContainFourCoreFamilies(t *testing.T) {
	assertCoreModelFamilies(t, catalogfixture.BuiltinModelCatalog("openrouter"), "or")
}

func assertCoreModelFamilies(t *testing.T, catalog domain.ModelCandidateCatalog, prefix string) {
	t.Helper()
	keys := make([]string, 0, len(catalog.Models))
	for _, model := range catalog.Models {
		keys = append(keys, model.Key)
	}
	for _, family := range []string{"gpt-6-1-sol", "claude-sonnet-5-5", "gemini-4-argon", "grok-4-7"} {
		require.Contains(t, keys, prefix+"-"+family)
	}
}
