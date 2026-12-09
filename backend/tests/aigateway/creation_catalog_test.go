package aigateway_test

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

type publishedRoleLimits struct {
	Types    []string `json:"types"`
	Modes    []string `json:"for_modes"`
	MaxCount int      `json:"max_count"`
	MinCount int      `json:"min_count"`
	MaxBytes int64    `json:"max_bytes"`
	MaxMS    int64    `json:"max_ms"`
}

func assertPublishedReferenceRoles(t *testing.T, model domain.Model, item catalog.ModelCatalogItem) {
	t.Helper()
	var limits struct {
		Roles map[string]json.RawMessage `json:"roles"`
	}
	require.NoError(t, json.Unmarshal(item.CurrentVersion.Limits, &limits))
	rule := func(role, mode, kind string, count int) publishedRoleLimits {
		t.Helper()
		require.Contains(t, item.InputRoles, role)
		var detail publishedRoleLimits
		require.NoError(t, json.Unmarshal(limits.Roles[role], &detail))
		require.Contains(t, detail.Types, kind)
		require.Contains(t, detail.Modes, mode)
		require.Positive(t, detail.MaxCount)
		if count != 0 {
			require.Equal(t, count, detail.MaxCount)
		}
		return detail
	}
	for _, mode := range model.Modes {
		switch mode {
		case "avatar":
			picture, audio := rule("character_image", mode, "image", 1), rule("driving_audio", mode, "audio", 1)
			require.Equal(t, 1, picture.MinCount)
			require.Equal(t, 1, audio.MinCount)
			require.EqualValues(t, 4999999, picture.MaxBytes)
			require.EqualValues(t, 59999, audio.MaxMS)
			require.NotContains(t, item.InputRoles, "driving_video")
		case "motion":
			picture, video := rule("character_image", mode, "image", 1), rule("driving_video", mode, "video", 1)
			require.Equal(t, 1, picture.MinCount)
			require.Equal(t, 1, video.MinCount)
			require.EqualValues(t, 4699999, picture.MaxBytes)
			require.EqualValues(t, 30000, video.MaxMS)
			require.NotContains(t, item.InputRoles, "driving_audio")
		case "omni_audio":
			if model.Price.MediaTariff != nil && model.Price.MediaTariff.ArkAudio != nil {
				rule("reference_image", mode, "image", 1)
				rule("reference_audio", mode, "audio", 0)
				break
			}
			picture, audio := rule("reference_image", mode, "image", 1), rule("reference_audio", mode, "audio", 3)
			require.EqualValues(t, 10000000, picture.MaxBytes)
			require.EqualValues(t, 30000, audio.MaxMS)
		case "image2image":
			picture := rule("reference_image", mode, "image", 0)
			if model.Price.MediaTariff != nil && model.Price.MediaTariff.Meter == domain.ArkImagePixels {
				require.NotContains(t, item.InputRoles, "subject")
				require.Equal(t, 1, picture.MinCount)
			}
		}
	}
	if slices.Equal(model.Modes, []string{"text2video"}) || slices.Equal(model.Modes, []string{"text2audio"}) || slices.Equal(model.Modes, []string{"text2image"}) {
		require.Equal(t, []string{"prompt"}, item.InputRoles)
		require.Empty(t, limits.Roles)
	}
}

func TestCreationCatalogUsesDispatchableRouteForMode(t *testing.T) {
	db, _, model, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	query := catalog.NewListModelsQuery(aigateway.Catalog{DB: db})
	read := func(mode string) []catalog.ModelCatalogItem {
		t.Helper()
		page, err := query.Execute(t.Context(), actor, catalog.ListModelsInput{
			ProjectID: project, ModelKey: model.Name, Capability: "text.generate", Mode: mode,
		})
		require.NoError(t, err)
		return page.Models
	}
	var routes []struct{ ID, CredentialID uuid.UUID }
	require.NoError(t, db.Raw("SELECT id,credential_id FROM ai.route WHERE model_id=? ORDER BY priority,id", model.ID).Scan(&routes).Error)
	require.Len(t, routes, 2)
	for _, route := range routes {
		models := read("text_to_text")
		require.Len(t, models, 1)
		item := models[0]
		require.True(t, item.AvailableForMode(""))
		require.True(t, item.AvailableForMode("text_to_text"))
		require.False(t, item.AvailableForMode("text2video"))
		require.Equal(t, route.ID, item.ConfigVersionID)
		require.Equal(t, route.CredentialID, item.CredentialID)
		require.Empty(t, item.UnavailableReasons)
		require.Empty(t, item.ModeAvailability[0].UnavailableReasons)
		require.NoError(t, db.Exec("UPDATE ai.credential SET state='revoked' WHERE id=?", route.CredentialID).Error)
	}
	require.Empty(t, read("text_to_text"))
}

// Imported contracts without a preset key can use the selected driver's implemented
// roles. A failed lookup for a pinned contract cannot fall back to a different version.
func TestCreationCatalogBoundsImportedReferenceModes(t *testing.T) {
	db, store, _, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	query := catalog.NewListModelsQuery(aigateway.Catalog{DB: db})
	var pinned struct{ Key, Upstream string }
	require.NoError(t, db.Raw(`SELECT p.preset_version_id::text || '/' || p.model_key AS key, p.payload->>'provider_model_id' AS upstream
		FROM catalog.model_preset p JOIN catalog.provider_preset_version v ON v.id=p.preset_version_id
		WHERE p.model_key='ark-image-pro-50' ORDER BY v.version_no LIMIT 1`).Scan(&pinned).Error)
	require.NotEmpty(t, pinned.Key)
	for _, tc := range []struct {
		name, adapter, capability, mode, upstream, preset string
		inputRoles                                        []string
	}{
		{"custom-ark", "volcengine_ark", "image.generate", "image2image", "custom-image", "", []string{"reference_image", "subject"}},
		{"historical-pin", "volcengine_ark", "image.generate", "image2image", pinned.Upstream, pinned.Key, []string{"reference_image", "subject"}},
		{"wrong-upstream", "volcengine_ark", "image.generate", "image2image", "custom-image", pinned.Key, nil},
		{"suffixed-pin", "volcengine_ark", "image.generate", "image2image", pinned.Upstream, pinned.Key + "/extra", nil},
		{"missing-pin", "volcengine_ark", "image.generate", "image2image", "custom-image", uuid.NewString() + "/missing", nil},
		{"custom-t2v", "volcengine_ark", "video.generate", "text2video", "custom-video", "", nil},
		{"unknown-motion", "volcengine_motion", "video.generate", "motion", "another-model", "", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := mediaDispatch(t, tc.adapter, tc.capability, tc.mode, tc.upstream)
			m, r := d.Call.Model, d.Route
			m.Name, m.PresetKey, m.PurchaseCap = tc.name+"-"+uuid.NewString(), tc.preset, m.Price.Request
			r.ID, r.Credential, r.Supplier, r.Group = uuid.New(), uuid.New(), uuid.New(), uuid.NewString()
			require.NoError(t, store.PublishModel(t.Context(), m))
			require.NoError(t, store.PublishRoute(t.Context(), r, []byte("synthetic"), "fixture", 1, 60))
			page, err := query.Execute(t.Context(), actor, catalog.ListModelsInput{ProjectID: project, ModelKey: m.Name})
			require.NoError(t, err)
			require.Len(t, page.Models, 1)
			item := page.Models[0]
			require.Equal(t, append([]string{"prompt"}, tc.inputRoles...), item.InputRoles)
			var limits struct {
				Roles map[string]json.RawMessage `json:"roles"`
			}
			require.NoError(t, json.Unmarshal(item.CurrentVersion.Limits, &limits))
			for _, name := range tc.inputRoles {
				var role publishedRoleLimits
				require.NoError(t, json.Unmarshal(limits.Roles[name], &role))
				if tc.preset == "" {
					require.Equal(t, 1, role.MaxCount)
				} else {
					require.Equal(t, 8, role.MaxCount)
					require.JSONEq(t, "8", string(limits.Roles["_total_images"]))
				}
				require.Equal(t, []string{tc.mode}, role.Modes)
			}
		})
	}
}

func TestCreationCatalogProjectsDeclaredFrameRolesForVideoTokens(t *testing.T) {
	db, store, _, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	model := videoBillingModel(t, store)
	model.ID = uuid.New()
	model.Modes = []string{"text2video", "image2video"}
	require.NoError(t, store.PublishModel(t.Context(), model))
	route := mediaDispatch(t, "volcengine_ark", "video.generate", "image2video", "synthetic-video-sku").Route
	route.ID, route.ModelID, route.Credential, route.Supplier, route.Group = uuid.New(), model.ID, uuid.New(), uuid.New(), uuid.NewString()
	route.Purchase = model.Price
	require.NoError(t, store.PublishRoute(t.Context(), route, []byte("synthetic"), "fixture", 1, 60))
	page, err := catalog.NewListModelsQuery(aigateway.Catalog{DB: db}).Execute(t.Context(), actor, catalog.ListModelsInput{ProjectID: project, ModelKey: model.Name})
	require.NoError(t, err)
	require.Len(t, page.Models, 1)
	require.Equal(t, []string{"prompt", "first_frame", "last_frame"}, page.Models[0].InputRoles)
	require.JSONEq(t, `{"max_outputs":1,"roles":{"first_frame":{"types":["image"],"for_modes":["image2video"],"min_count":1,"max_count":1},"last_frame":{"types":["image"],"for_modes":["image2video"],"max_count":1}}}`, string(page.Models[0].CurrentVersion.Limits))
}
