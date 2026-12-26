package aigateway_test

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestImageEstimateOnAnEmptyDraftUsesPublishedSpecifications(t *testing.T) {
	db, store, _, actor := fixture(t, 100)
	project := entrypointProject(t, db, actor)
	for _, item := range []struct {
		adapter, upstream string
		tariff            *domain.MediaTariff
		params            map[string]any
		credits           string
	}{
		{"volcengine_ark", "doubao-seedream-5-0-pro-260628",
			&domain.MediaTariff{Meter: domain.ArkImagePixels, MaxQuantity: 8, Image: &domain.ImagePixelTariff{
				Tiers:               []domain.ImagePixelTier{{MaxPixels: 2610000, UnitPrice: "0.30"}, {UnitPrice: "0.60"}},
				FreeReferenceImages: 1, ReferenceUnitPrice: "0.02",
			}},
			map[string]any{"size": "1K"}, "3"},
		{"volcengine_ark", "doubao-seedream-5-5-261028",
			&domain.MediaTariff{Meter: domain.ArkImagePixels, MaxQuantity: 10, Image: &domain.ImagePixelTariff{
				Tiers:              []domain.ImagePixelTier{{MaxPixels: 2610000, UnitPrice: "0.13"}, {MaxPixels: 4630000, UnitPrice: "0.23"}, {MaxPixels: 8300000, UnitPrice: "0.52"}},
				ReferenceUnitPrice: "0.05",
			}},
			map[string]any{"size": "1536x1536"}, "2"},
		{"openai", "gpt-image-2.5-flare",
			&domain.MediaTariff{Meter: domain.ImageTokens, UnitPrice: "5", UnitSize: 1000000, OutputTokenPrice: "30"},
			map[string]any{"size": "1024x1024", "quality": "medium"}, "1"},
		{"openai", "gpt-image-2.5-flare",
			&domain.MediaTariff{Meter: domain.ImageTokens, UnitPrice: "5", UnitSize: 1000000, OutputTokenPrice: "30"},
			map[string]any{"size": "1024x1024", "quality": "high"}, "4"},
		{"openrouter", "openai/gpt-image-2",
			&domain.MediaTariff{Meter: domain.ReportedImageAmount, Adapter: "openrouter"}, nil, "4"},
		{"openrouter", "google/gemini-3.1-flash-image",
			&domain.MediaTariff{Meter: domain.ReportedImageAmount, Adapter: "openrouter"},
			map[string]any{"size": "1024x1024"}, "5"},
	} {
		t.Run(item.adapter+"/"+item.upstream+"/"+item.credits, func(t *testing.T) {
			d := mediaDispatch(t, item.adapter, "image.generate", "text2image", item.upstream)
			m := d.Call.Model
			m.Name, m.PurchaseCap = "estimate-"+uuid.NewString(), 10_000_000
			m.Price.MediaTariff, m.Price.Request = item.tariff, 0
			m.Price.Source = &domain.PriceSource{Adapter: item.adapter, Upstream: item.upstream}
			if item.adapter != "volcengine_ark" {
				m.Price.Currency, m.Price.FX = "USD", "7"
			}
			m.Parameters = make(map[string]domain.Parameter)
			for key, value := range item.params {
				raw, err := json.Marshal(value)
				require.NoError(t, err)
				m.Parameters[key] = domain.Parameter{Type: "string", Default: raw}
			}
			require.NoError(t, store.PublishModel(t.Context(), m))
			version, mode := m.ID.String(), "text2image"
			creation := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db}, Authorize: fixtureAuthority}
			result, err := creation.Estimate(t.Context(), actor, project, prompt.Draft{
				SchemaVersion: 1, ModelVersion: &version, Mode: &mode,
				Params: map[string]any{}, References: []prompt.Reference{},
				Document: prompt.Document{Type: "doc", Content: []prompt.Paragraph{{Type: "paragraph"}}},
				LabelState: prompt.LabelState{
					HighWater:   map[string]int64{"image": 0, "video": 0, "audio": 0, "subject": 0},
					Allocations: map[string]prompt.LabelAllocation{},
				},
			})
			require.NoError(t, err)
			require.Equal(t, item.credits, result.Credits)
			require.Equal(t, "estimate", result.Kind)
			wallet, err := store.Wallet(t.Context(), actor.ScopeID)
			require.NoError(t, err)
			require.EqualValues(t, 100, wallet["available"])
			require.Zero(t, wallet["held"])
		})
	}
}
