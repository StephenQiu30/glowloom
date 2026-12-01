package aigateway_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	catalogapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	gatewayhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/http"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

func TestCombinedOnboardingUsesReviewedPriceAndReplaysAtomically(t *testing.T) {
	db, _, model, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	engine := gin.New()
	api := engine.Group("/api")
	session := api.Group("", func(c *gin.Context) { c.Set("principal", actor) })
	keyChecks, generations := 0, 0
	upstream := mediaClient(func(r *http.Request) (*http.Response, error) {
		switch r.Method {
		case http.MethodGet:
			require.Equal(t, "ark.cn-beijing.volces.com", r.Host)
			require.Equal(t, "/api/v3/models", r.URL.Path)
			keyChecks++
			return mediaResponse(200, `{"object":"list","data":[{"id":"doubao-seed-2-1-pro-260915"}]}`), nil
		case http.MethodPost:
			require.Equal(t, "provider.example", r.Host)
			require.Equal(t, "/v1/chat/completions", r.URL.Path)
			generations++
			return mediaResponse(200, `{"model":"custom-upstream","choices":[{"index":0,"message":{"role":"assistant","content":"OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":3}}`), nil
		default:
			t.Fatalf("unexpected upstream method %s", r.Method)
			return nil, nil
		}
	})
	gatewayhttp.New(db, aigateway.Authority, upstream, onboardingSealer{}, gatewayhttp.KeyVerification{Discover: fixtureModelGrant(upstream.VerifyProviderKey), MACKey: testProviderKeyMAC(t)}).Register(api, session)
	store := pg.New(db, actor, aigateway.Authority)
	model.ID = uuid.New()
	model.Name = "draft-" + model.ID.String()
	model.PresetKey = arkPresetVersion + "ark-chat"
	model.Tools, model.Stream = false, false
	model.Price = domain.Price{}
	model.MaxInput, model.MaxOutput, model.PurchaseCap = 8192, 100, 10_000_000
	route := domain.Route{ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(), Group: uuid.NewString(), Protocol: "chat", BaseURL: "https://ark.cn-beijing.volces.com/api/v3", UpstreamModel: "doubao-seed-2-1-pro-260915"}
	in := map[string]any{"model": model, "route": route, "scope_id": actor.ScopeID, "project_id": project, "concurrency": 1, "rpm": 10}
	post := func(data []byte) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/ai/admin/onboarding", bytes.NewReader(data))
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)
		return w
	}
	submit := func() *httptest.ResponseRecorder {
		raw, err := json.Marshal(in)
		require.NoError(t, err)
		return post(raw)
	}
	in["project_id"] = uuid.New()
	require.Equal(t, 403, submit().Code)
	in["project_id"] = project
	in["expected_snapshot"] = "outdated"
	var check application.PrepareOnboardingInput
	cmd, _ := json.Marshal(in)
	require.NoError(t, json.Unmarshal(cmd, &check))
	_, cause := store.PrepareModelOnboarding(t.Context(), check)
	require.ErrorIs(t, cause, domain.ErrConflict)
	require.Equal(t, 409, submit().Code)
	delete(in, "expected_snapshot")
	other := route
	other.UpstreamModel = "unrelated"
	in["route"] = other
	require.Equal(t, 400, submit().Code)
	in["route"] = route
	raw, err := json.Marshal(in)
	require.NoError(t, err)
	results := make([]*httptest.ResponseRecorder, 5)
	var wg sync.WaitGroup
	for i := range results {
		wg.Add(1)
		go func() {
			defer wg.Done()
			results[i] = post(raw)
		}()
	}
	wg.Wait()
	for _, result := range results {
		require.Equal(t, 201, result.Code, result.Body.String())
		var review pg.OnboardingReview
		require.NoError(t, json.Unmarshal(result.Body.Bytes(), &review))
		require.Equal(t, route.ID, review.ID)
		require.Equal(t, "prepared", review.State)
	}
	work, err := store.OnboardingWork(t.Context(), route.ID)
	require.NoError(t, err)
	require.Equal(t, work.Input.Route.Purchase, work.Model.Price)
	require.Equal(t, "1", work.Model.Price.Multiplier)
	require.Equal(t, "1", work.Model.Price.Discount)
	in["multiplier"] = "1.5"
	require.Equal(t, 409, submit().Code)
	var modelCount int64
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.model WHERE id=? AND draft AND NOT enabled", model.ID).Scan(&modelCount).Error)
	require.EqualValues(t, 1, modelCount)

	verify := func(id uuid.UUID, approval map[string]any) *httptest.ResponseRecorder {
		b, err := json.Marshal(approval)
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/ai/admin/onboarding/"+id.String()+"/verify", bytes.NewReader(b))
		response := httptest.NewRecorder()
		engine.ServeHTTP(response, req)
		require.NotContains(t, response.Body.String(), "fixture-secret")
		return response
	}
	checkActive := func(id uuid.UUID, expected domain.Model) {
		review, err := store.ReviewOnboarding(t.Context(), id)
		require.NoError(t, err)
		require.Equal(t, "active", review.State)
		require.True(t, review.Available)
		listed, err := store.Model(t.Context(), expected.Name, expected.Protocol)
		require.NoError(t, err)
		require.Equal(t, expected.ID, listed.ID)
		var stored bool
		require.NoError(t, db.Raw("SELECT EXISTS(SELECT 1 FROM ai.route r JOIN ai.credential c ON c.id=r.credential_id WHERE r.id=? AND r.enabled AND c.state='active' AND octet_length(c.ciphertext)>0)", id).Row().Scan(&stored))
		require.True(t, stored)
	}
	require.Zero(t, keyChecks+generations)
	auth := map[string]any{"key": "fixture-secret", "credits": 0, "purchase_micros": 0}
	result := verify(route.ID, auth)
	require.Equal(t, 200, result.Code, result.Body.String())
	checkActive(route.ID, model)
	require.Equal(t, 1, keyChecks)
	require.Zero(t, generations)
	var operations int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", route.ID).Row().Scan(&operations))
	require.Zero(t, operations)

	// A custom route supplies its purchase price just once. Invalid configuration
	// must roll back the model as well as the candidate.
	model.ID, model.PresetKey = uuid.New(), ""
	model.Name = "custom-" + model.ID.String()
	route.ID, route.ModelID = uuid.New(), model.ID
	route.BaseURL, route.UpstreamModel = "https://provider.example/v1", "custom-upstream"
	route.Supplier, route.Group = uuid.New(), uuid.NewString()
	in["verification"] = application.GenerationTrial
	route.Purchase = domain.Price{Input: 2000000, Output: 3000000, Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1"}
	in["model"], in["route"] = model, route
	in["concurrency"] = 0
	require.Equal(t, 400, submit().Code)
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.model WHERE id=?", model.ID).Scan(&modelCount).Error)
	require.Zero(t, modelCount)
	in["concurrency"] = 1
	result = submit()
	require.Equal(t, 201, result.Code, result.Body.String())
	work, err = store.OnboardingWork(t.Context(), route.ID)
	require.NoError(t, err)
	require.Equal(t, route.Purchase.Input, work.Model.Price.Input)
	require.Equal(t, "1.5", work.Model.Price.Multiplier)
	require.Equal(t, "1", work.Input.Route.Purchase.Multiplier)
	require.Len(t, work.Plan.Probes, 1)
	auth["credits"], auth["purchase_micros"] = work.Plan.Credits, work.Plan.PurchaseMicros
	require.Equal(t, 422, verify(route.ID, auth).Code)
	require.Zero(t, generations)
	auth["confirm_trial"] = true
	for range 2 {
		result = verify(route.ID, auth)
		require.Equal(t, 202, result.Code, result.Body.String())
	}
	runtime := aigateway.Runtime{DB: db, Provider: upstream}
	handlers := map[string]taskruntime.Handler{}
	runtime.RegisterWorker(handlers)
	for range 3 {
		_, err = handlers[pg.OnboardingKind](t.Context(), taskruntime.Job{Kind: pg.OnboardingKind, BusinessID: route.ID.String()})
		require.NoError(t, err)
	}
	checkActive(route.ID, model)
	require.Equal(t, 1, generations)
	var settlements int
	var spent int64
	require.NoError(t, db.Raw("SELECT count(*),coalesce(sum(e.spent_delta),0) FROM ai.request r JOIN ai.money_event e ON e.request_id=r.id WHERE r.run_id=? AND r.state='settled' AND e.kind='settle'", route.ID).Row().Scan(&settlements, &spent))
	require.Equal(t, 1, settlements)
	require.EqualValues(t, 1, spent)

	// A separately authorized creator request can now use the custom model.
	creation := aigateway.Creation{Runtime: &runtime}
	quote, err := creation.Quote(t.Context(), actor, project, uuid.NewString(), entrypointTextInput(model))
	require.NoError(t, err)
	_, err = creation.Confirm(t.Context(), actor, project, quote.OperationID, "confirm-custom-creation")
	require.NoError(t, err)
	for range 2 {
		_, err = handlers[pg.ExecutionKind](t.Context(), taskruntime.Job{Kind: pg.ExecutionKind, BusinessID: quote.OperationID.String()})
		require.NoError(t, err)
	}
	task, err := creation.Task(t.Context(), actor, project, quote.OperationID)
	require.NoError(t, err)
	require.Equal(t, "completed", string(task.Status))
	require.Equal(t, 2, generations, "one onboarding trial and one creator request")
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.money_event WHERE request_id=? AND kind='settle'", quote.OperationID).Row().Scan(&settlements))
	require.Equal(t, 1, settlements)

	// The same custom endpoint can add a model with its verified key. A changed endpoint cannot receive it.
	in["credential_route"] = route.ID
	model.ID = uuid.New()
	model.Name = "custom-added-" + model.ID.String()
	route.ID, route.ModelID = uuid.New(), model.ID
	route.UpstreamModel = "custom-extra"
	in["model"], in["route"] = model, route
	other = route
	other.BaseURL = "https://second.example/v1"
	in["route"] = other
	require.Equal(t, http.StatusConflict, submit().Code)
	in["route"] = route
	result = submit()
	require.Equal(t, 201, result.Code, result.Body.String())
	var review pg.OnboardingReview
	require.NoError(t, json.Unmarshal(result.Body.Bytes(), &review))
	require.True(t, review.StoredCredential)
	result = verify(route.ID, map[string]any{"credits": review.Plan.Credits, "purchase_micros": review.Plan.PurchaseMicros, "confirm_trial": true})
	require.Equal(t, 202, result.Code, result.Body.String())
	var credentials int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.credential WHERE supplier_id=?", route.Supplier).Row().Scan(&credentials))
	require.Equal(t, 1, credentials)
}

func TestCombinedOnboardingCatalogueActivatesEveryGenerationPreset(t *testing.T) {
	base, _, _, actor := fixture(t, 100000)
	db := base.Begin()
	require.NoError(t, db.Error)
	t.Cleanup(func() { require.NoError(t, db.Rollback().Error) })
	store := pg.New(db, actor, aigateway.Authority)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	engine := gin.New()
	api := engine.Group("/api")
	session := api.Group("", func(c *gin.Context) { c.Set("principal", actor) })
	fixtures := newPresetExecution(t, db, actor, project)
	gatewayhttp.New(db, aigateway.Authority, fixtures.client, fixtures.sealer, gatewayhttp.KeyVerification{Discover: fixtureModelGrant(fixtures.client.VerifyProviderKey), MACKey: testProviderKeyMAC(t)}).Register(api, session)
	query := catalogapp.NewListModelsQuery(aigateway.Catalog{DB: db})
	configuration := httptest.NewRecorder()
	engine.ServeHTTP(configuration, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/ai/admin/configuration", nil))
	require.Equal(t, http.StatusOK, configuration.Code, configuration.Body.String())
	var directory struct {
		Presets []struct {
			Key           string              `json:"key"`
			Name          string              `json:"onboarding_name"`
			PriceSnapshot string              `json:"price_snapshot"`
			Adapter       string              `json:"adapter"`
			Upstream      string              `json:"upstream"`
			BaseURL       string              `json:"base_url"`
			Capability    string              `json:"capability"`
			Modes         []string            `json:"modes"`
			Protocols     []string            `json:"protocols"`
			MediaTariff   *domain.MediaTariff `json:"media_tariff"`
			TextTariff    *domain.TextTariff  `json:"text_tariff"`
			Quick         *struct {
				Resolution string `json:"resolution"`
			} `json:"quick_onboarding"`
		} `json:"model_presets"`
	}
	require.NoError(t, json.Unmarshal(configuration.Body.Bytes(), &directory))
	require.NotEmpty(t, directory.Presets)
	var published []uuid.UUID
	var embeddingPresets []string
	for _, row := range directory.Presets {
		if row.Capability == domain.EmbeddingCapability {
			// The separate vector contract requires a paid probe with a settled vector receipt.
			require.Equal(t, []string{domain.EmbeddingProtocol}, row.Protocols)
			require.Empty(t, row.Modes)
			require.NotEmpty(t, row.PriceSnapshot)
			embeddingPresets = append(embeddingPresets, row.Upstream)
			continue
		}
		t.Run(row.Adapter+"/"+row.Upstream, func(t *testing.T) {
			require.NotEmpty(t, row.PriceSnapshot)
			require.NotEmpty(t, row.Protocols)
			path := "/api/ai/admin/onboarding"
			var input any
			if row.Quick != nil {
				path += "/preset"
				input = domain.QuickOnboardingInput{PresetKey: row.Key, ScopeID: actor.ScopeID, ProjectID: project}
			} else {
				model := domain.Model{ID: uuid.New(), Name: row.Name, Protocol: row.Protocols[0], PresetKey: row.Key, MaxInput: 32768, MaxOutput: 4096, PurchaseCap: 10_000_000}
				if row.TextTariff != nil && row.TextTariff.MaxInput > 0 {
					model.MaxInput = min(model.MaxInput, row.TextTariff.MaxInput)
				}
				if row.MediaTariff != nil && row.MediaTariff.Meter == domain.OutputVideoSeconds {
					price := domain.Price{Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1", MediaTariff: row.MediaTariff}
					purchaseLimit, err := price.UpperCost(model.MaxInput, model.MaxOutput)
					require.NoError(t, err)
					model.PurchaseCap = purchaseLimit
				}
				route := domain.Route{ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(), Group: uuid.NewString(), UpstreamModel: row.Upstream, BaseURL: row.BaseURL, Protocol: model.Protocol}
				if row.Capability != "text.generate" {
					model.Protocol, route.Protocol = "media", "media"
					model.Capability, model.Modes, model.OutputPolicy = row.Capability, row.Modes, "provider_success_v1"
					spec, found := catalog.GetAdapterSpec(row.Adapter)
					require.True(t, found)
					driver := catalog.ProviderConfig{AdapterKey: row.Adapter, BaseURL: row.BaseURL, Region: spec.AllowedRegion, Capabilities: []string{strings.TrimSuffix(row.Capability, ".generate")}, TimeoutSeconds: 60, ConcurrencyLimit: 1, RateLimitPerMin: 10}
					config, err := json.Marshal(driver)
					require.NoError(t, err)
					route.DriverConfig = config
				}
				input = application.PrepareOnboardingInput{Model: model, Onboarding: application.Onboarding{Scope: actor.ScopeID, Project: project, Route: route, Concurrency: 1, RPM: 10}, ExpectedSnapshot: row.PriceSnapshot}
			}
			body, err := json.Marshal(input)
			require.NoError(t, err)
			req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, path, bytes.NewReader(body))
			res := httptest.NewRecorder()
			engine.ServeHTTP(res, req)
			require.Contains(t, []int{200, 201}, res.Code, res.Body.String())
			var review pg.OnboardingReview
			require.NoError(t, json.Unmarshal(res.Body.Bytes(), &review))
			work, err := store.OnboardingWork(t.Context(), review.ID)
			require.NoError(t, err)
			require.NotNil(t, work.Model.Price.Source)
			require.Equal(t, row.PriceSnapshot, work.Model.Price.Source.Snapshot)
			require.Equal(t, work.Model.Price, work.Input.Route.Purchase)
			require.True(t, review.Plan.ReadOnlyKey())
			fixtures.current = t
			fixtures.upstream = row.Upstream
			verify := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/ai/admin/onboarding/"+review.ID.String()+"/verify", strings.NewReader(`{"key":"directory-fixture","credits":0,"purchase_micros":0}`))
			verified := httptest.NewRecorder()
			engine.ServeHTTP(verified, verify)
			require.Equal(t, http.StatusOK, verified.Code, verified.Body.String())
			require.NoError(t, json.Unmarshal(verified.Body.Bytes(), &review))
			require.Equal(t, "active", review.State)
			require.True(t, review.Available)
			found, err := query.Execute(t.Context(), actor, catalogapp.ListModelsInput{ProjectID: project, ModelKey: work.Model.Name, Capability: row.Capability})
			require.NoError(t, err)
			require.Len(t, found.Models, 1)
			item := found.Models[0]
			require.Equal(t, review.ModelID, item.ID)
			assertPublishedReferenceRoles(t, work.Model, item)
			published = append(published, item.ID)
			modes := work.Model.Modes
			if work.Model.Protocol != "media" {
				modes = []string{"text_to_text"}
			}
			for _, mode := range modes {
				t.Run(mode, func(t *testing.T) {
					fixtures.current = t
					fixtures.run(t, work.Model, row.Capability, mode)
					require.True(t, item.AvailableForMode(mode), "enabled catalog item must admit its published mode")
				})
			}
		})
	}
	require.Contains(t, embeddingPresets, domain.EmbeddingModel)
	// Later activations must not replace an earlier supplier's identically named model.
	var stillAvailable int64
	require.NoError(t, db.Table("ai.available_model").Where("id IN ?", published).Count(&stillAvailable).Error)
	require.EqualValues(t, len(published), stillAvailable)
	require.NoError(t, db.Exec("SET CONSTRAINTS ALL IMMEDIATE").Error)
}

func TestQuickOnboardingReusesOriginalCandidateWithoutPriceSource(t *testing.T) {
	db, _, _, actor := fixture(t)
	tx := db.Begin()
	require.NoError(t, tx.Error)
	t.Cleanup(func() { require.NoError(t, tx.Rollback().Error) })
	store := pg.New(tx, actor, fixtureAuthority)
	input := domain.QuickOnboardingInput{PresetKey: arkPresetVersion + "ark-video-fast", ScopeID: actor.ScopeID, ProjectID: uuid.New()}
	first, err := store.PrepareFromPreset(t.Context(), input)
	require.NoError(t, err)
	work, err := store.OnboardingWork(t.Context(), first.ID)
	require.NoError(t, err)
	require.NotNil(t, work.Model.Price.Source)

	// Recreate the immutable pre-source contract for a second project.
	work.Model.Price.Source = nil
	work.Model.ID = uuid.Nil
	document, err := json.Marshal(work.Model)
	require.NoError(t, err)
	work.Model.ID = uuid.NewSHA1(uuid.NameSpaceURL, document)
	work.Input.Project = uuid.New()
	work.Input.Route.ID, work.Input.Route.ModelID = uuid.New(), work.Model.ID
	work.Input.Route.Purchase.Source = nil
	require.NoError(t, store.StageModel(t.Context(), work.Model))
	require.NoError(t, store.PrepareOnboarding(t.Context(), work.Input))
	input.ProjectID = work.Input.Project
	replay, err := store.PrepareFromPreset(t.Context(), input)
	require.NoError(t, err)
	require.Equal(t, work.Input.Route.ID, replay.ID)
	frozen, err := store.OnboardingWork(t.Context(), replay.ID)
	require.NoError(t, err)
	require.Nil(t, frozen.Model.Price.Source)
	require.Equal(t, work.Model.Price, frozen.Model.Price)
}
