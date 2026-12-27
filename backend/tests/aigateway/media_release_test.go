package aigateway_test

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	gwmodel "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

const seedreamPro = "doubao-seedream-5-0-pro-260628"
const seedream55 = "doubao-seedream-5-5-261028"
const seedance20 = "doubao-seedance-2-0-260128"

func mediaReviews(t *testing.T, upstream string, onlyModes ...string) *releaseFixture {
	t.Helper()
	f, ch, capability, modes, driver, revision, reference := mediaChannel(t, upstream, onlyModes...)
	exec := func(sql string, args ...any) {
		t.Helper()
		q := f.db.Exec(sql, args...)
		require.NoError(t, q.Error)
		require.Positive(t, q.RowsAffected)
	}
	mode := uuid.New()
	// A reviewed one-credit supplement is permitted only for this video fixture.
	var supplement int64
	if capability == "video" {
		supplement = 1
	}
	exec(`INSERT INTO ai.mode_spec(id,revision_id,upstream_revision_id,mode,driver_version,supports_stream,approved_modes,max_supplement_credits)
 SELECT ?,active_revision_id,?,?,?,false,ARRAY(SELECT jsonb_array_elements_text(?::jsonb)),? FROM ai.logical_model WHERE id=?`, mode, revision, capability, driver, string(modes), supplement, f.cmd.ModelID)
	exec(`INSERT INTO ai.route_verification SELECT ?,?,r.id,r.channel_id,c.id,c.key_fingerprint,ch.base_url,r.upstream_model_id,c.quota_group,
 'isolated',now(),now()+interval '1 hour' FROM ai.logical_model_route r JOIN ai.channel ch ON ch.id=r.channel_id
 JOIN ai.channel_credential c ON c.channel_id=r.channel_id WHERE ch.id=?`, f.cmd.VerificationID, mode, ch.ID)
	exec(`INSERT INTO ai.tariff_version VALUES(?,'purchase',NULL,?,?,1,now(),now()+interval '1 hour','CNY',1,1,1,'isolated purchase')`, f.cmd.PurchaseVersionID, f.cmd.VerificationID, reference)
	exec(`INSERT INTO ai.tariff_version VALUES(?,'sale',?,NULL,?,1,now(),now()+interval '1 hour','CNY',1,1,1,'isolated sale')`, f.cmd.SaleVersionID, mode, reference)
	for _, v := range []uuid.UUID{f.cmd.PurchaseVersionID, f.cmd.SaleVersionID} {
		exec(`INSERT INTO ai.tariff_item SELECT ?,metric,unit_quantity,rate FROM catalog.reference_item WHERE reference_id=?`, v, reference)
	}
	return f
}

func (f *releaseFixture) publishMedia(ctx context.Context, t *testing.T) domain.Model {
	t.Helper()
	id, err := f.store.PublishModelRelease(ctx, f.cmd)
	require.NoError(t, err)
	f.release = id
	m, route, err := pg.PreviewRelease(ctx, f.db, id)
	require.NoError(t, err)
	require.Equal(t, m.VersionID(), id)
	require.NotEmpty(t, route.DriverConfig)
	require.Empty(t, route.Ciphertext)
	require.Equal(t, f.cmd.ModelID, m.ID)
	return m
}

func TestMediaReleaseContracts(t *testing.T) {
	for _, model := range []string{seedreamPro, seedream55, "doubao-seedream-5-0-flash-260915", seedance20, "doubao-seedance-2-0-fast-260128", "doubao-seedance-2-0-mini-260615", "doubao-seedance-2-5-260628", "doubao-seedance-2-5-flash-261115", "doubao-seedance-2-6-261215"} {
		t.Run(model, func(t *testing.T) {
			f := mediaReviews(t, model)
			_, err := f.store.PublishTextRelease(t.Context(), f.cmd)
			require.ErrorIs(t, err, domain.ErrUnavailable)
			m := f.publishMedia(t.Context(), t)
			require.NotEmpty(t, m.Parameters)
			require.Equal(t, model, m.Release.ResponseModel)
			require.Positive(t, m.PurchaseCap)
			if m.VideoMetering != nil {
				require.NotEmpty(t, m.VideoMetering.ReferenceTable.Version)
			}
		})
	}
}

func TestMediaReleaseAdminCatalog(t *testing.T) {
	for _, test := range []struct{ upstream, mode, metric, amount string }{
		{seedance20, "text2video", "video.output.720p", "46"},
		{seedreamPro, "image2image", "image.output.2610000", "0.3"},
	} {
		t.Run(test.mode, func(t *testing.T) {
			f := mediaReviews(t, test.upstream, test.mode)
			pending := f.adminModel(t)
			require.NotEmpty(t, pending.ConfiguredRoutes)
			require.True(t, pending.ConfiguredRoutes[0].CanReviewMedia)
			require.Equal(t, "CNY", pending.ConfiguredRoutes[0].ReviewCurrency)
			require.False(t, pending.Available)
			require.Empty(t, pending.Routes)
			require.Nil(t, pending.PublishedMedia)
			ctx := t.Context()
			f.publishMedia(ctx, t)
			current := f.adminModel(t)
			require.True(t, current.Available)
			require.Nil(t, current.PublishedChat)
			require.Nil(t, current.SalePrice)
			require.Len(t, current.Routes, 1)
			require.NotNil(t, current.PublishedMedia)
			terms := current.PublishedMedia
			require.Equal(t, []string{test.mode}, terms.Modes)
			require.Equal(t, current.Routes[0].ID, terms.RouteID)
			var matched int
			for _, rate := range terms.Rates {
				require.NotContains(t, rate.Metric, "video.reference.")
				require.NotContains(t, rate.Metric, "image.layer.")
				if rate.Metric == test.metric {
					require.Equal(t, test.amount, rate.Sale)
					require.Equal(t, test.amount, rate.Purchase)
					matched++
				}
			}
			require.Equal(t, 1, matched)
			free := gwmodel.PricingFree
			require.ErrorIs(t, f.catalog.UpdateLogicalModel(ctx, current.ID, catalog.UpdateLogicalModelInput{PricingMode: &free}), gwmodel.ErrInvalid)
			require.NoError(t, f.db.Exec(`UPDATE ai.channel_credential SET state='draining' WHERE id=(SELECT credential_id FROM ai.model_release WHERE id=?)`, f.release).Error)
			paused := f.adminModel(t)
			require.False(t, paused.Available)
			require.Nil(t, paused.PublishedMedia)
			require.Empty(t, paused.Routes)
		})
	}
}

func TestMediaReleaseProviderReferences(t *testing.T) {
	ctx := t.Context()
	store := catalog.NewStore(database(t), nil)
	var listed []gwmodel.CatalogModel
	for _, id := range []string{seedreamPro, seedream55, "doubao-seedream-5-0-flash-260915", seedance20, "doubao-seedance-2-0-fast-260128", "doubao-seedance-2-0-mini-260615", "doubao-seedance-2-5-260628", "doubao-seedance-2-5-flash-261115", "doubao-seedance-2-6-261215"} {
		listed = append(listed, gwmodel.CatalogModel{ID: id, Source: "live"})
	}
	refs, err := store.ModelReferences(ctx, catalog.DiscoveryRequest{PresetID: "volcengine_ark"}, listed)
	require.NoError(t, err)
	seen := map[string]gwmodel.CatalogModel{}
	for _, item := range refs {
		require.NotContains(t, seen, item.ID)
		seen[item.ID] = item
		require.Equal(t, gwmodel.Protocol("ark_"+string(item.Capability)), item.Protocol)
		require.Nil(t, item.PriceReference, "the text price DTO cannot express media tiers")
		require.NotEmpty(t, item.CapabilitySpec["modes"])
	}
	require.Len(t, seen, 9)
	require.Equal(t, "volcengine/seedance-2.0", seen[seedance20].LogicalCode)
	require.Equal(t, "volcengine/seedream-5.5", seen[seedream55].LogicalCode)
	require.Equal(t, "Seedream 5.0 Pro", seen[seedreamPro].DisplayName)
	for _, req := range []catalog.DiscoveryRequest{{PresetID: "volcengine_ark"}, {PresetID: "volcengine_ark", BaseURL: "https://example.test"}, {PresetID: "volcengine_ark", Headers: map[string]string{"X-Tier": "other"}}, {PresetID: "volcengine_ark", APIFormat: gwmodel.APIFormatOpenAI}} {
		live := gwmodel.CatalogModel{ID: seedreamPro, Source: "live", Capability: gwmodel.CapabilityChat}
		models, err := store.ModelReferences(ctx, req, []gwmodel.CatalogModel{live})
		require.NoError(t, err)
		if req.BaseURL != "" || req.APIFormat != "" || len(req.Headers) > 0 {
			require.Equal(t, []gwmodel.CatalogModel{live}, models)
			continue
		}
		require.Len(t, models, 1)
		require.Equal(t, gwmodel.CapabilityImage, models[0].Capability)
		require.Equal(t, "live", models[0].Source)
	}
}

func TestMediaReleaseChannelSelectionCannotSetPrices(t *testing.T) {
	f := newReleaseAccount(t)
	ctx := t.Context()
	selected := gwmodel.ChannelModelSelection{UpstreamModelID: seedreamPro, LogicalCode: f.name, Capability: gwmodel.CapabilityImage, Protocol: gwmodel.ProtocolArkImage, Enabled: true, PurchasePrice: &gwmodel.PriceSpec{PerImage: 999, Currency: "CNY"}}
	input := catalog.SaveChannelInput{Name: f.name, PresetID: "volcengine_ark", APIFormat: "volcengine_ark", APIKey: "fixture-channel", SelectedModels: []gwmodel.ChannelModelSelection{selected}}
	ch, err := f.catalog.SaveChannel(ctx, input)
	require.NoError(t, err)
	require.Len(t, ch.SelectedModels, 1)
	require.Nil(t, ch.SelectedModels[0].PurchasePrice)
	var draft string
	require.NoError(t, f.db.Raw("SELECT purchase_price_json::text FROM ai.logical_model_route WHERE channel_id=?", ch.ID).Row().Scan(&draft))
	require.JSONEq(t, "{}", draft)
	input.Name = f.name + "-conflict"
	input.SelectedModels[0].Capability = gwmodel.CapabilityAudio
	_, err = f.catalog.SaveChannel(ctx, input)
	require.ErrorIs(t, err, gwmodel.ErrInvalid)
}

func mediaChannel(t *testing.T, upstream string, onlyModes ...string) (*releaseFixture, gwmodel.Channel, string, []byte, string, uuid.UUID, uuid.UUID) {
	t.Helper()
	f := newReleaseAccount(t)
	f.name = "media-" + uuid.NewString()
	ctx := t.Context()
	var capability, driver string
	var modes []byte
	var revision, reference uuid.UUID
	require.NoError(t, f.db.Raw(`SELECT split_part(m.payload->>'capability','.',1),m.payload->'modes',
 CASE WHEN p.image_tariff IS NULL THEN 'ark_video_tokens_v1' ELSE 'ark_image_pixels_v1' END,
 p.upstream_revision_id,p.reference_id FROM catalog.media_profile p
 JOIN catalog.model_preset m USING(preset_version_id,model_key)
 WHERE m.payload->>'provider_model_id'=?`, upstream).Row().Scan(&capability, &modes, &driver, &revision, &reference))
	if len(onlyModes) > 0 {
		var err error
		modes, err = json.Marshal(onlyModes)
		require.NoError(t, err)
	}
	ch, err := f.catalog.SaveChannel(ctx, catalog.SaveChannelInput{Name: f.name, PresetID: "volcengine_ark", APIFormat: "volcengine_ark",
		BaseURL: "https://ark.cn-beijing.volces.com/api/v3", APIKey: "isolated-media-fixture", QuotaGroup: uuid.NewString(), MaxConcurrency: 2, RPMLimit: 20,
		SelectedModels: []gwmodel.ChannelModelSelection{{UpstreamModelID: upstream, LogicalCode: f.name, Capability: gwmodel.Capability(capability), Protocol: gwmodel.Protocol("ark_" + capability), Enabled: true}}})
	require.NoError(t, err)
	f.cmd = pg.ModelPublication{VerificationID: uuid.New(), SaleVersionID: uuid.New(), PurchaseVersionID: uuid.New()}
	require.NoError(t, f.db.Raw("SELECT id FROM ai.logical_model WHERE code=?", f.name).Row().Scan(&f.cmd.ModelID))
	return f, ch, capability, modes, driver, revision, reference
}

func TestDirectMedia(t *testing.T) {
	for _, upstream := range []string{seedreamPro, seedream55, "doubao-seedream-5-0-flash-260915", seedance20, "doubao-seedance-2-0-fast-260128", "doubao-seedance-2-0-mini-260615", "doubao-seedance-2-5-260628", "doubao-seedance-2-5-flash-261115", "doubao-seedance-2-6-261215"} {
		t.Run(upstream, func(t *testing.T) {
			f, ch, _, _, _, _, _ := mediaChannel(t, upstream)
			ctx := t.Context()
			var route uuid.UUID
			require.NoError(t, f.db.Raw("SELECT id FROM ai.logical_model_route WHERE channel_id=?", ch.ID).Row().Scan(&route))
			key := []byte(uuid.NewString()[:32])
			in := pg.DirectReview{ModelID: f.cmd.ModelID, RouteID: route, Multiplier: "1.5"}
			preview, err := f.store.PreviewMediaRoute(ctx, in, key)
			require.NoError(t, err)
			require.NotEmpty(t, preview.Rates)
			require.Positive(t, preview.Credits)
			if upstream == "doubao-seedance-2-6-261215" {
				require.EqualValues(t, 7560000, preview.PurchaseMicros)
			}
			require.Equal(t, preview.PurchaseMicros*3, preview.SaleMicros*2)
			pending := f.adminModel(t)
			require.False(t, pending.Available)
			require.True(t, pending.ConfiguredRoutes[0].CanReviewMedia)
			discover := func(_ context.Context, r domain.Route) ([]string, error) {
				require.Equal(t, "media", r.Protocol)
				endpoint, ok := application.KeyEndpointFor(r)
				require.True(t, ok)
				require.Equal(t, "volcengine_ark", endpoint.Provider)
				return []string{upstream}, nil
			}
			tampered := preview.Confirmation
			tampered.Review.Multiplier = "1"
			_, err = f.store.ConfirmMediaRoute(ctx, tampered, key, discover)
			require.ErrorIs(t, err, domain.ErrConflict)
			_, err = f.store.ConfirmMediaRoute(ctx, preview.Confirmation, key, func(context.Context, domain.Route) ([]string, error) { return nil, nil })
			require.ErrorIs(t, err, domain.ErrProviderKeyScope)
			var id uuid.UUID
			err = f.db.Connection(func(conn *gorm.DB) error {
				conn = conn.Session(&gorm.Session{NewDB: true})
				if err := conn.Exec("SET ROLE glowloom_app").Error; err != nil {
					return err
				}
				defer func() { require.NoError(t, conn.Exec("RESET ROLE").Error) }()
				store := pg.New(conn, f.actor, f.auth)
				current, err := store.PreviewMediaRoute(ctx, in, key)
				if err != nil {
					return err
				}
				id, err = store.ConfirmMediaRoute(ctx, current.Confirmation, key, discover)
				preview = current
				return err
			})
			require.NoError(t, err)
			require.True(t, f.adminModel(t).Available)
			again, err := f.store.ConfirmMediaRoute(ctx, preview.Confirmation, key, discover)
			require.NoError(t, err)
			require.Equal(t, id, again)
		})
	}
}

func TestOpenAIImageDirect(t *testing.T) {
	for _, id := range []string{"gpt-image-2.5-flare", "gpt-image-2.5-sunburst", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst"} {
		t.Run(id, func(t *testing.T) {
			f, m := publishOpenAIImage(t, id)
			verifyImageQuote(t, f, m)
			require.True(t, f.adminModel(t).Available)
		})
	}
}

func publishOpenAIImage(t *testing.T, id string) (*releaseFixture, domain.Model) {
	t.Helper()
	f := newReleaseAccount(t)
	ctx := t.Context()
	_, err := f.catalog.SaveChannel(ctx, catalog.SaveChannelInput{Name: f.name, PresetID: "openai", APIFormat: "openai", BaseURL: "https://api.openai.com/v1", APIKey: "fixture-image", QuotaGroup: uuid.NewString(), MaxConcurrency: 1, RPMLimit: 10, SelectedModels: []gwmodel.ChannelModelSelection{{LogicalCode: f.name, UpstreamModelID: id, Capability: "image", Enabled: true, Protocol: "openai_image"}}})
	require.NoError(t, err)
	require.NoError(t, f.db.Raw("SELECT id FROM ai.logical_model WHERE code=?", f.name).Row().Scan(&f.cmd.ModelID))
	r := f.adminModel(t).ConfiguredRoutes[0]
	require.True(t, r.CanReviewMedia)
	require.Equal(t, "USD", r.ReviewCurrency)
	key := []byte(uuid.NewString()[:32])
	in := pg.DirectReview{ModelID: f.cmd.ModelID, RouteID: r.ID, Multiplier: "1.5", FX: "7"}
	preview, err := f.store.PreviewMediaRoute(ctx, in, key)
	require.NoError(t, err)
	require.EqualValues(t, 213500, preview.PurchaseMicros)
	require.EqualValues(t, 320250, preview.SaleMicros)
	release, err := f.store.ConfirmMediaRoute(ctx, preview.Confirmation, key, func(context.Context, domain.Route) ([]string, error) { return []string{id}, nil })
	require.NoError(t, err)
	m, _, err := pg.PreviewRelease(ctx, f.db, release)
	require.NoError(t, err)
	require.Equal(t, "7", m.Price.FX)
	f.release = release
	return f, m
}
