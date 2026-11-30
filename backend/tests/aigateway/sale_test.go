package aigateway_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	gatewayhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/http"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestPublishModelSaleFreezesExistingQuotesAndKeepsVerifiedSupply(t *testing.T) {
	db, store, original, actor := fixture(t, 10000)
	ctx := t.Context()
	quoted := call(t, original, actor)
	priorQuote, err := store.Quote(ctx, quoted)
	require.NoError(t, err)
	inFlight, err := store.Admit(ctx, call(t, original, actor))
	require.NoError(t, err)
	require.True(t, inFlight.Send)

	price := original.Price
	price.Multiplier = "100"
	change := pg.SaleChange{Price: price}
	engine := gin.New()
	api := engine.Group("/api")
	session := api.Group("", func(c *gin.Context) { c.Set("principal", actor) })
	gatewayhttp.New(db, fixtureAuthority, nil, nil).Register(api, session)
	saleURL := "/api/ai/admin/models/" + original.ID.String() + "/price"
	send := func(method, path string, payload any) *httptest.ResponseRecorder {
		t.Helper()
		body, err := json.Marshal(payload)
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(ctx, method, path, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		engine.ServeHTTP(response, req)
		return response
	}
	usage := domain.Usage{Input: 100, Output: 20}
	preview := send(http.MethodPost, saleURL+"/preview", struct {
		pg.SaleChange
		Usage domain.Usage `json:"usage"`
	}{change, usage})
	require.Equal(t, http.StatusOK, preview.Code, preview.Body.String())
	expectedMicros, err := price.Cost(usage)
	require.NoError(t, err)
	expectedCredits, err := domain.Credits(expectedMicros)
	require.NoError(t, err)
	var result struct{ Credits int64 }
	require.NoError(t, json.Unmarshal(preview.Body.Bytes(), &result))
	require.Equal(t, expectedCredits, result.Credits)
	var versions int64
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.model_sale WHERE model_id=?", original.ID).Row().Scan(&versions))
	require.Zero(t, versions)

	response := send(http.MethodPut, saleURL, change)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var published domain.Model
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &published))
	require.Equal(t, original.ID, published.ID)
	require.EqualValues(t, 1, published.SaleVersion)
	_, err = store.ModelSale(ctx, original.ID, change, true)
	require.ErrorIs(t, err, domain.ErrConflict)

	resolved, err := store.Model(ctx, original.Name, original.Protocol)
	require.NoError(t, err)
	require.Equal(t, published, resolved)
	newQuote, err := store.Quote(ctx, call(t, resolved, actor))
	require.NoError(t, err)
	require.Greater(t, newQuote.Credits, priorQuote.Credits)
	replay, err := application.Prepare(resolved, quoted.Actor, quoted.Scope, quoted.Project, quoted.Run, quoted.Key, quoted.Origin, quoted.Raw)
	require.NoError(t, err)
	replayed, err := store.Quote(ctx, replay)
	require.NoError(t, err)
	require.Equal(t, priorQuote.Credits, replayed.Credits)
	frozen, err := store.LoadQuote(ctx, actor.ScopeID, quoted.ID)
	require.NoError(t, err)
	require.Equal(t, original.Price, frozen.Model.Price)
	fromQuote, err := store.Admit(ctx, frozen)
	require.NoError(t, err)
	require.True(t, fromQuote.Send)
	_, err = store.Admit(ctx, call(t, original, actor))
	require.ErrorIs(t, err, domain.ErrUnavailable)

	// A procurement revision affects only subsequent attempts. Neither price
	// publication creates a new route, credential, or upstream trial.
	purchase := inFlight.Route.Purchase
	purchase.Multiplier = "2"
	nextRoute, err := store.PublishRoutePurchase(ctx, inFlight.Route.ID, pg.SaleChange{Price: purchase})
	require.NoError(t, err)
	require.Equal(t, inFlight.Route.Credential, nextRoute.Credential)
	require.EqualValues(t, 1, nextRoute.PurchaseVersion)
	cost, err := inFlight.Route.Purchase.Cost(usage)
	require.NoError(t, err)
	require.NoError(t, store.SaveReceipt(ctx, inFlight.Call.ID, inFlight.Attempt, domain.Receipt{
		Usage: usage, PurchaseMicros: cost, Body: json.RawMessage(`{"choices":[]}`),
	}))
	settled, err := store.Settle(ctx, inFlight.Call.ID)
	require.NoError(t, err)
	require.EqualValues(t, 1, settled.Charged)
	ready, err := store.Admit(ctx, newQuote.Call)
	require.NoError(t, err)
	require.Equal(t, inFlight.Route.ID, ready.Route.ID)
	require.Equal(t, purchase, ready.Route.Purchase)
	require.Equal(t, price, ready.Call.Model.Price)

	require.NoError(t, db.Raw("SELECT count(*) FROM ai.route WHERE model_id=?", original.ID).Row().Scan(&versions))
	require.EqualValues(t, 2, versions)
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.onboarding WHERE model_id=?", original.ID).Row().Scan(&versions))
	require.Zero(t, versions)
}

func TestRestoreSupplierSaleChecksSnapshotAndPreservesLegacyContract(t *testing.T) {
	_, store, model, actor := fixture(t)
	ctx := t.Context()
	selected := readPricePreset(t, store, "volcengine_ark", "doubao-seed-2-1-lite-260915")
	require.Len(t, selected.Snapshot, 64)
	model.ID = uuid.New()
	model.Name += " supplier restore"
	model.PresetKey = selected.Key
	require.NoError(t, store.PublishModel(ctx, model))
	route := domain.Route{ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(), Credential: uuid.New(), Group: uuid.NewString(), Protocol: "chat", BaseURL: selected.BaseURL, UpstreamModel: selected.Upstream, Purchase: model.Price}
	require.NoError(t, store.PublishRoute(ctx, route, []byte("test"), "fixture", 1, 5))
	frozen, err := store.Quote(ctx, call(t, model, actor))
	require.NoError(t, err)
	untracked := model.Price
	untracked.Source = &domain.PriceSource{Mode: "supplier", Snapshot: "forged"}
	untracked.Discount = "0.8"
	preview, err := store.ModelSale(ctx, model.ID, pg.SaleChange{Price: untracked}, false)
	require.NoError(t, err)
	require.Nil(t, preview.Price.Source)
	change := pg.SaleChange{PricingMode: "supplier", ExpectedSnapshot: "obsolete", Price: domain.Price{Input: 99, Multiplier: "1.5"}}
	_, err = store.ModelSale(ctx, model.ID, change, true)
	require.ErrorIs(t, err, domain.ErrConflict)
	change.ExpectedSnapshot = selected.Snapshot
	restored, err := store.ModelSale(ctx, model.ID, change, true)
	require.NoError(t, err)
	require.Equal(t, selected.Snapshot, restored.Price.Source.Snapshot)
	require.EqualValues(t, 800000, restored.Price.Input)
	require.Equal(t, "1.5", restored.Price.Multiplier)
	require.Equal(t, "1", restored.Price.Discount)
	factorOnly := restored.Price
	factorOnly.Source = &domain.PriceSource{Mode: "supplier", Snapshot: "forged"}
	factorOnly.Multiplier = "2"
	preview, err = store.ModelSale(ctx, model.ID, pg.SaleChange{Version: restored.SaleVersion, Price: factorOnly}, false)
	require.NoError(t, err)
	require.Equal(t, restored.Price.Source, preview.Price.Source)
	factorOnly.Input++
	preview, err = store.ModelSale(ctx, model.ID, pg.SaleChange{Version: restored.SaleVersion, Price: factorOnly}, false)
	require.NoError(t, err)
	require.Equal(t, &domain.PriceSource{Mode: "custom"}, preview.Price.Source)
	prior, err := store.LoadQuote(ctx, actor.ScopeID, frozen.ID)
	require.NoError(t, err)
	require.Equal(t, model.Price, prior.Model.Price)
	_, err = store.Admit(ctx, prior)
	require.NoError(t, err)
}

func TestPresetUsesProcurementRevisionOfPublishedSupplierPair(t *testing.T) {
	db, _, _, actor := fixture(t)
	tx := db.Begin()
	require.NoError(t, tx.Error)
	t.Cleanup(func() { require.NoError(t, tx.Rollback().Error) })
	provider, model, purchase, sale := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	require.NoError(t, tx.Exec(`INSERT INTO catalog.provider(id,key,name,adapter_key,region) VALUES(?,?,'Fixture','volcengine_ark','domestic')`, provider, "supplier-"+provider.String()).Error)
	require.NoError(t, tx.Exec(`INSERT INTO catalog.model_profile(id,model_key,provider_id,capability,display_name) VALUES(?,?,?,'text.generate','Fixture')`, model, "fixture-"+model.String(), provider).Error)
	const rule = `{"input_micros_per_1k":3000,"output_micros_per_1k":4500}`
	const source = "https://example.invalid/rates"
	require.NoError(t, tx.Exec(`INSERT INTO catalog.price_rule_version(id,model_profile_id,version_no,unit,rule,currency,effective_from,source_url,reviewed_at)
        VALUES(?,?,1,'per_1k_tokens',?::jsonb,'CNY',now(),?,now()),
              (?,?,2,'per_1k_tokens',?::jsonb || jsonb_build_object('procurement_price_version_id',?::text,'markup_multiplier','2'),'CNY',now(),?,now())`,
		purchase, model, rule, source, sale, model, rule, purchase.String(), source).Error)
	require.NoError(t, tx.Exec(`INSERT INTO catalog.model_price_candidate(id,adapter_key,provider_model_id,source_url,source_hash,parser_version,source_fetched_at,currency,unit,rule,source_pricing,status,published_price_version_id,reviewed_by,reviewed_at)
        VALUES(?,'volcengine_ark','doubao-seed-2-1-lite-260915',?,repeat('a',64),?,now(),'CNY','per_1k_tokens',?::jsonb,'{}','published',?,?,now())`,
		uuid.New(), source, uuid.NewString(), rule, sale, actor.ID).Error)
	cfg, err := pg.New(tx, actor, fixtureAuthority).Configuration(t.Context())
	require.NoError(t, err)
	data, err := json.Marshal(cfg["model_presets"])
	require.NoError(t, err)
	var rows []struct {
		Model    string                         `json:"upstream"`
		Revision string                         `json:"price_revision"`
		URL      string                         `json:"price_source_url"`
		Snapshot string                         `json:"price_snapshot"`
		Token    *struct{ Input, Output int64 } `json:"token_price"`
	}
	require.NoError(t, json.Unmarshal(data, &rows))
	for _, row := range rows {
		if row.Model == "doubao-seed-2-1-lite-260915" {
			require.Equal(t, purchase.String(), row.Revision)
			require.Equal(t, source, row.URL)
			require.Len(t, row.Snapshot, 64)
			require.NotNil(t, row.Token)
			require.EqualValues(t, 3_000_000, row.Token.Input)
			require.EqualValues(t, 4_500_000, row.Token.Output)
			// A new reviewed tariff with a different meter supersedes the public
			// video reference. None of its older resolution snapshots may be selected.
			const videoModel = "doubao-seedance-2-0-mini-260615"
			require.NoError(t, tx.Exec(`INSERT INTO catalog.model_price_candidate(id,adapter_key,provider_model_id,source_url,source_hash,parser_version,source_fetched_at,currency,unit,rule,source_pricing,status,published_price_version_id,reviewed_by,reviewed_at)
              SELECT ?,adapter_key,?,source_url,source_hash,parser_version,source_fetched_at,currency,unit,rule,source_pricing,status,published_price_version_id,reviewed_by,reviewed_at FROM catalog.model_price_candidate WHERE published_price_version_id=? AND provider_model_id=?`, uuid.New(), videoModel, sale, row.Model).Error)
			video := readPricePreset(t, pg.New(tx, actor, fixtureAuthority), "volcengine_ark", videoModel)
			require.Empty(t, video.Snapshot)
			require.Empty(t, video.ByResolution)
			return
		}
	}
	t.Fatal("missing reviewed supplier preset")
}

func TestOnboardingReviewSeparatesSaleExampleFromReadOnlyCheck(t *testing.T) {
	_, store, model, actor := fixture(t)
	ctx := t.Context()
	model.ID, model.Name = uuid.New(), "priced-example-"+uuid.NewString()
	model.Price = domain.Price{Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1", Request: 2_000_000}
	model.PurchaseCap = 2_000_000
	require.NoError(t, store.StageModel(ctx, model))
	route := domain.Route{ID: uuid.New(), ModelID: model.ID, Protocol: "chat", BaseURL: "https://api.deepseek.com", UpstreamModel: "sample", Group: uuid.NewString(), Supplier: uuid.New(), Purchase: model.Price}
	require.NoError(t, store.PrepareOnboarding(ctx, application.Onboarding{Route: route, Scope: actor.ScopeID, Verification: application.ReadOnlyKeyVerification, Concurrency: 1, RPM: 5}))
	review, err := store.ReviewOnboarding(ctx, route.ID)
	require.NoError(t, err)
	require.Equal(t, &application.SaleExample{Label: "1 次调用", Credits: 20}, review.SaleExample)
	require.Zero(t, review.Plan.Credits)
	require.Empty(t, review.Plan.Probes)
}
