package aigateway_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	cataloghttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/http"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	catalogdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	gatewayhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/http"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

func TestOnboardingModelDraftKeepsLiveAlias(t *testing.T) {
	db, store, live, actor := fixture(t)
	engine := gin.New()
	api := engine.Group("/api")
	session := api.Group("", func(c *gin.Context) { c.Set("principal", actor) })
	gatewayhttp.New(db, fixtureAuthority, nil, nil).Register(api, session)

	next := live
	next.ID = uuid.New()
	body, err := json.Marshal(next)
	require.NoError(t, err)
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/ai/admin/models", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	engine.ServeHTTP(w, req)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	current, err := store.Model(t.Context(), live.Name, live.Protocol)
	require.NoError(t, err)
	require.Equal(t, live.ID, current.ID, "preparation must leave the current version available")
}

type onboardingSealer struct{}

func (onboardingSealer) KeyID() string { return "fixture" }
func (onboardingSealer) Seal(uuid.UUID, uuid.UUID, json.RawMessage) ([]byte, error) {
	return []byte("sealed-test-value"), nil
}

func TestOnboardingChargesOnceAndSwitchesOnlyOnEvidence(t *testing.T) {
	db, legacy, live, actor := fixture(t, 0)
	entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	store := pg.New(db, actor, aigateway.Authority)

	var sends atomic.Int64
	fail := atomic.Bool{}
	upstream := provider.New(keyFixture{}, &http.Client{Transport: transportFunc(func(r *http.Request) (*http.Response, error) {
		sends.Add(1)
		require.Equal(t, "Bearer fixture-only", r.Header.Get("Authorization"))
		var input struct {
			Model  string
			Stream bool
			Tools  []json.RawMessage
		}
		require.NoError(t, json.NewDecoder(r.Body).Decode(&input))
		require.Equal(t, "actual-supplier", input.Model)
		header := http.Header{"Content-Type": {"application/json"}}
		body := `{"model":"actual-supplier","choices":[{"index":0,"message":{"role":"assistant","content":"OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":3}}`
		if len(input.Tools) > 0 {
			body = strings.ReplaceAll(response("chat", input.Stream, false), `"name":"read"`, `"name":"verify"`)
		} else if input.Stream {
			body = "data: {\"model\":\"actual-supplier\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"OK\"},\"finish_reason\":null}]}\n\n" +
				"data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n" +
				"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":3}}\n\n" +
				"data: [DONE]\n\n"
		}
		status := http.StatusOK
		if fail.Load() {
			status, body = http.StatusUnauthorized, `{"error":{"message":"supplier error"}}`
		}
		return &http.Response{StatusCode: status, Header: header, Body: io.NopCloser(strings.NewReader(body))}, nil
	})})
	engine := gin.New()
	api := engine.Group("/api")
	session := api.Group("", func(c *gin.Context) { c.Set("principal", actor) })
	gatewayhttp.New(db, aigateway.Authority, upstream, onboardingSealer{}).Register(api, session)
	request := func(method, path string, body any) *httptest.ResponseRecorder {
		t.Helper()
		raw, err := json.Marshal(body)
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(t.Context(), method, "/api/ai/admin/"+path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Creation-Scope", actor.ScopeID.String())
		result := httptest.NewRecorder()
		engine.ServeHTTP(result, req)
		return result
	}

	next := live
	next.ID = uuid.New()
	w := request(http.MethodPost, "models", next)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	in := application.Onboarding{
		Route: domain.Route{ID: uuid.New(), ModelID: next.ID, Supplier: uuid.New(), Group: uuid.NewString(), Protocol: "chat", BaseURL: "https://8.8.8.8/v1", UpstreamModel: "actual-supplier", Purchase: live.Price},
		Scope: actor.ScopeID, Verification: application.GenerationTrial, Concurrency: 2, RPM: 10000,
	}
	// This supplier account has a verified limit of two concurrent calls, including one trial slot.
	require.NoError(t, db.Exec("INSERT INTO ai.quota(name,concurrency,requests_per_minute) VALUES(?,2,10000)", "account/"+in.Route.Supplier.String()).Error)
	require.Equal(t, http.StatusBadRequest, request(http.MethodPost, "routes", in).Code, "caller-supplied billing scope or quota is not a preparation input")
	require.Equal(t, http.StatusBadRequest, request(http.MethodPost, "routes", map[string]any{"route": in.Route, "key": "not-allowed-here"}).Code)
	invalid := in
	invalid.Route.Priority = -1
	require.Equal(t, http.StatusBadRequest, request(http.MethodPost, "routes", routePreparation(invalid)).Code)
	w = request(http.MethodPost, "routes", routePreparation(in))
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	var review pg.OnboardingReview
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &review))
	require.Equal(t, "prepared", review.State)
	require.Len(t, review.Plan.Probes, 4)
	require.Nil(t, review.ValidationBudget)
	require.Empty(t, review.Probes)
	require.Zero(t, sends.Load())
	ordinary := call(t, next, actor)
	_, err := legacy.Admit(t.Context(), ordinary)
	require.ErrorIs(t, err, domain.ErrUnavailable)

	path := "onboarding/" + in.Route.ID.String()
	firstPath := path
	approval := map[string]any{"key": "synthetic-api-key", "purchase_micros": review.Plan.PurchaseMicros, "confirm_trial": true}
	badApproval := map[string]any{"key": "synthetic-api-key", "purchase_micros": review.Plan.PurchaseMicros - 1, "confirm_trial": true}
	delete(approval, "confirm_trial")
	w = request(http.MethodPost, path+"/verify", approval)
	require.Equal(t, http.StatusUnprocessableEntity, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), "trial_confirmation_required")
	approval["confirm_trial"] = true
	require.Equal(t, http.StatusPaymentRequired, request(http.MethodPost, path+"/verify", badApproval).Code)
	require.Zero(t, sends.Load())
	for range 2 {
		w = request(http.MethodPost, path+"/verify", approval)
		require.Equal(t, http.StatusAccepted, w.Code, w.Body.String())
		require.NotContains(t, w.Body.String(), "synthetic-api-key")
	}
	current, err := legacy.Model(t.Context(), live.Name, live.Protocol)
	require.NoError(t, err)
	require.Equal(t, live.ID, current.ID)

	runtime := &aigateway.Runtime{DB: db, Provider: upstream}
	handlers := map[string]taskruntime.Handler{}
	runtime.RegisterWorker(handlers)
	job := taskruntime.Job{Kind: pg.OnboardingKind, BusinessID: in.Route.ID.String()}
	for range 6 {
		_, err := handlers[pg.OnboardingKind](t.Context(), job)
		require.NoError(t, err)
	}
	require.EqualValues(t, 4, sends.Load())
	current, err = legacy.Model(t.Context(), live.Name, live.Protocol)
	require.NoError(t, err)
	require.Equal(t, next.ID, current.ID)
	review, err = store.ReviewOnboarding(t.Context(), in.Route.ID)
	require.NoError(t, err)
	require.Equal(t, "active", review.State)
	require.Len(t, review.Probes, 4)
	var settled int
	require.NoError(t, db.Raw(`SELECT count(*) FROM ai.money_event e JOIN ai.request r ON r.id=e.request_id WHERE r.run_id=? AND e.kind='settle'`, in.Route.ID).Row().Scan(&settled))
	require.Zero(t, settled, "platform verification must not spend creator credits")
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.validation_attempt WHERE budget_id=? AND actual_micros IS NOT NULL", in.Route.ID).Row().Scan(&settled))
	require.Equal(t, 4, settled)
	var spent int64
	require.NoError(t, db.Raw("SELECT spent_micros FROM ai.validation_budget WHERE onboarding_id=?", in.Route.ID).Row().Scan(&spent))
	require.Positive(t, spent)
	require.Equal(t, &pg.ValidationBudget{LimitMicros: review.Plan.PurchaseMicros, SpentMicros: spent}, review.ValidationBudget)

	// A later candidate can stay indeterminate without unpublishing the active version.
	later := next
	later.ID = uuid.New()
	require.Equal(t, http.StatusCreated, request(http.MethodPost, "models", later).Code)
	in.Route.ID, in.Route.ModelID = uuid.New(), later.ID
	w = request(http.MethodPost, "routes", routePreparation(in))
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	path = "onboarding/" + in.Route.ID.String()
	require.Equal(t, http.StatusAccepted, request(http.MethodPost, path+"/verify", approval).Code)
	fail.Store(true)
	job.BusinessID = in.Route.ID.String()
	for range 2 {
		_, err := handlers[pg.OnboardingKind](t.Context(), job)
		require.NoError(t, err)
	}
	require.EqualValues(t, 5, sends.Load(), "unknown provider response must never cause a second submission")
	current, err = legacy.Model(t.Context(), live.Name, live.Protocol)
	require.NoError(t, err)
	require.Equal(t, next.ID, current.ID)
	review, err = store.ReviewOnboarding(t.Context(), in.Route.ID)
	require.NoError(t, err)
	require.Equal(t, "verifying", review.State)
	require.Equal(t, "unknown", review.Probes[0].State)

	require.Equal(t, http.StatusNoContent, request(http.MethodPost, firstPath+"/rollback", nil).Code)
	current, err = legacy.Model(t.Context(), live.Name, live.Protocol)
	require.NoError(t, err)
	require.Equal(t, live.ID, current.ID)
}

func TestOnboardingConcurrentEquivalentRoutesShareOneBudget(t *testing.T) {
	db, _, model, actor := fixture(t, 1000)
	entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	ctx := t.Context()
	store := pg.New(db, actor, aigateway.Authority)
	in := application.Onboarding{
		Scope: actor.ScopeID, Concurrency: 2, RPM: 1000,
		Route: domain.Route{ModelID: model.ID, Supplier: uuid.New(), Group: uuid.NewString(), Protocol: model.Protocol,
			BaseURL: "https://8.8.8.8/v1", UpstreamModel: "actual-supplier", Purchase: model.Price},
	}
	var candidates [2]pg.OnboardingReview
	for i := range candidates {
		in.Route.ID = uuid.New()
		require.NoError(t, store.PrepareOnboarding(ctx, in))
		review, err := store.ReviewOnboarding(ctx, in.Route.ID)
		require.NoError(t, err)
		candidates[i] = review
	}
	var seals atomic.Int64
	var selected [2]uuid.UUID
	var outcomes [2]error
	var requests sync.WaitGroup
	for i, candidate := range candidates {
		requests.Go(func() {
			selected[i], outcomes[i] = store.ConfirmOnboarding(ctx, candidate.ID, candidate.Plan.Credits, candidate.Plan.PurchaseMicros,
				func(uuid.UUID, uuid.UUID) ([]byte, string, error) {
					seals.Add(1)
					return []byte("sealed fixture"), "fixture", nil
				})
		})
	}
	requests.Wait()
	require.NoError(t, outcomes[0])
	require.NoError(t, outcomes[1])
	require.Equal(t, selected[0], selected[1])
	require.EqualValues(t, 1, seals.Load())
	var budgets int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.validation_budget WHERE onboarding_id IN ?", []uuid.UUID{candidates[0].ID, candidates[1].ID}).Scan(&budgets).Error)
	require.Equal(t, 1, budgets)
}

func TestOnboardingCompetingCandidatesAndTransactionFailure(t *testing.T) {
	db, oldStore, model, actor := fixture(t)
	entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	store := pg.New(db, actor, aigateway.Authority)
	prepare := func() application.Onboarding {
		t.Helper()
		next := model
		next.ID = uuid.New()
		require.NoError(t, store.StageModel(t.Context(), next))
		in := application.Onboarding{
			Route: domain.Route{ID: uuid.New(), ModelID: next.ID, Supplier: uuid.New(), Group: uuid.NewString(), Protocol: "chat", BaseURL: "https://8.8.8.8/v1", UpstreamModel: "actual-supplier", Purchase: model.Price},
			Scope: actor.ScopeID, Concurrency: 2, RPM: 1000,
		}
		require.NoError(t, store.PrepareOnboarding(t.Context(), in))
		review, err := store.ReviewOnboarding(t.Context(), in.Route.ID)
		require.NoError(t, err)
		_, err = store.ConfirmOnboarding(t.Context(), in.Route.ID, review.Plan.Credits, review.Plan.PurchaseMicros,
			func(uuid.UUID, uuid.UUID) ([]byte, string, error) { return []byte("sealed fixture"), "fixture", nil })
		require.NoError(t, err)
		work, err := store.OnboardingWork(t.Context(), in.Route.ID)
		require.NoError(t, err)
		validation := store.WithOnboarding(in.Route.ID, nil)
		for index, probe := range work.Plan.Probes {
			call, err := application.OnboardingCall(work.Input, next, actor.ID, probe, index)
			require.NoError(t, err)
			dispatched, err := validation.Admit(t.Context(), call)
			require.NoError(t, err)
			require.True(t, dispatched.Send)
			body := json.RawMessage(`{"choices":[{"message":{"content":"OK"}}]}`)
			if probe.Tool {
				body = json.RawMessage(`{"choices":[{"message":{"tool_calls":[{"function":{"name":"verify"}}]}}]}`)
			}
			usage := domain.Usage{Input: 12, Output: 3}
			micros, err := model.Price.Cost(usage)
			require.NoError(t, err)
			require.NoError(t, store.SaveReceipt(t.Context(), call.ID, dispatched.Attempt, domain.Receipt{Body: body, Usage: usage, PurchaseMicros: micros}))
			_, err = store.Settle(t.Context(), call.ID)
			require.NoError(t, err)
		}
		return in
	}
	a, b := prepare(), prepare()
	abort := errors.New("abort enclosing publish transaction")
	require.ErrorIs(t, db.Transaction(func(tx *gorm.DB) error {
		if err := pg.New(tx, actor, aigateway.Authority).PublishVerified(t.Context(), a.Route.ID); err != nil {
			return err
		}
		return abort
	}), abort)
	current, err := oldStore.Model(t.Context(), model.Name, model.Protocol)
	require.NoError(t, err)
	require.Equal(t, model.ID, current.ID)

	errs := make(chan error, 2)
	var wg sync.WaitGroup
	for _, candidate := range []application.Onboarding{a, b} {
		wg.Go(func() { errs <- store.PublishVerified(t.Context(), candidate.Route.ID) })
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		require.NoError(t, err)
	}
	var winner pg.OnboardingReview
	states := []string{}
	for _, candidate := range []application.Onboarding{a, b} {
		review, err := store.ReviewOnboarding(t.Context(), candidate.Route.ID)
		require.NoError(t, err)
		states = append(states, review.State)
		if review.State == "active" {
			winner = review
		}
	}
	require.ElementsMatch(t, []string{"active", "stale"}, states)
	current, err = oldStore.Model(t.Context(), model.Name, model.Protocol)
	require.NoError(t, err)
	require.Equal(t, winner.ModelID, current.ID)
	var dispatches int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.route WHERE model_id=? AND enabled", winner.ModelID).Row().Scan(&dispatches))
	require.Equal(t, 1, dispatches)
}

func TestVideoTrialSeparatesPurchaseEstimateFromApprovalCeiling(t *testing.T) {
	db, _, _, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	store := pg.New(db, actor, aigateway.Authority)
	preset := domain.ArkQuickOnboarding{
		Resolution: "720p", Ratio: "16:9", TestDurationSeconds: 5,
		TestPrompt: "A ceramic cup", SaleMicrosPerMillion: 36_000_000,
	}
	model, price, probe, err := preset.SeedanceDraft("", "video-trial-"+uuid.NewString(), domain.ArkVideoEstimateProfile{
		FramesPerSecond: 24, PixelsPerToken: 1024, MinOutputSeconds: 4, MaxOutputSeconds: 15,
		Resolutions: map[string]domain.ArkVideoEstimateRate{
			"720p": {CNYPerMillionWithoutVideo: 23, Geometries: map[string]domain.VideoGeometry{"16:9": {Width: 1280, Height: 720}}},
		},
	})
	require.NoError(t, err)
	require.NoError(t, store.StageModel(t.Context(), model))
	route := mediaDispatch(t, "volcengine_ark", model.Capability, probe.Mode, "fixture-video").Route
	route.ID, route.ModelID, route.Supplier, route.Group, route.Purchase = uuid.New(), model.ID, uuid.New(), uuid.NewString(), price
	raw, err := json.Marshal(probe)
	require.NoError(t, err)
	require.NoError(t, store.PrepareOnboarding(t.Context(), application.Onboarding{
		Route: route, Scope: actor.ScopeID, Project: project, Verification: application.GenerationTrial,
		MediaTests: []json.RawMessage{raw}, Concurrency: 1, RPM: 60,
	}))
	review, err := store.ReviewOnboarding(t.Context(), route.ID)
	require.NoError(t, err)
	require.NotNil(t, review.Plan.EstimatedPurchaseMicros)
	require.EqualValues(t, 2_484_000, *review.Plan.EstimatedPurchaseMicros)
	require.EqualValues(t, 7_452_000, review.Plan.PurchaseMicros)
}

func TestOnboardingMediaWaitsForOriginalPollAndDelivery(t *testing.T) {
	db, legacy, _, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	store := pg.New(db, actor, aigateway.Authority)
	live := mediaModel(t, legacy, "image.generate", "provider_success_v1")
	next := live
	next.ID = uuid.New()
	require.NoError(t, store.StageModel(t.Context(), next))
	var old struct{ Document []byte }
	require.NoError(t, db.Raw("SELECT document FROM ai.route WHERE model_id=?", live.ID).Scan(&old).Error)
	var route domain.Route
	require.NoError(t, json.Unmarshal(old.Document, &route))
	route.ID, route.ModelID = uuid.New(), next.ID
	mediaInput := domain.MediaInput{Model: next.Name, Capability: next.Capability, Mode: next.Modes[0], Prompt: "synthetic image", OutputCount: 1}
	raw, err := json.Marshal(mediaInput)
	require.NoError(t, err)
	in := application.Onboarding{Route: route, Scope: actor.ScopeID, Project: project, MediaTests: []json.RawMessage{raw}, Concurrency: 2, RPM: 10000}
	require.NoError(t, store.PrepareOnboarding(t.Context(), in))
	review, err := store.ReviewOnboarding(t.Context(), route.ID)
	require.NoError(t, err)
	_, err = store.ConfirmOnboarding(t.Context(), route.ID, review.Plan.Credits, review.Plan.PurchaseMicros,
		func(uuid.UUID, uuid.UUID) ([]byte, string, error) { return []byte("sealed fixture"), "fixture", nil })
	require.NoError(t, err)

	objects := &durableBytes{t: t, db: db, routes: pgmedia.NewStorageRoutes(db), files: map[string][]byte{}}
	runtime := &aigateway.Runtime{DB: db, Objects: fixtureMediaStorage(t, db), MediaArchive: mediaapp.NewGeneratedOutputArchiver(objects.routes, objects, mediaflow.FFProber{}, mediaflow.FFRenderer{})}
	sends, polls := 0, 0
	var originalCredential uuid.UUID
	runtime.Provider = providerFunc(func(_ context.Context, d application.Dispatch, _ func(json.RawMessage) error) (domain.Receipt, error) {
		require.Equal(t, route.ID, d.Route.ID)
		if d.PollTask == "" {
			sends++
			originalCredential = d.Route.Credential
			return domain.Receipt{Pending: true, UpstreamID: "original-image-task", Body: json.RawMessage(`{}`)}, nil
		}
		polls++
		require.Equal(t, originalCredential, d.Route.Credential)
		require.Equal(t, "original-image-task", d.PollTask)
		body, err := json.Marshal(operation.GenerationResult{
			Outcome: operation.ProviderOutcomeCompleted,
			State:   operation.ProviderTaskSucceeded,
			TaskID:  d.PollTask,
			Images:  []operation.GeneratedImage{{Bytes: pngBytes(t), MediaType: "image/png"}},
		})
		require.NoError(t, err)
		return domain.Receipt{Body: body, UpstreamID: d.PollTask, PurchaseMicros: route.Purchase.Request}, nil
	})
	handlers := map[string]taskruntime.Handler{}
	runtime.RegisterWorker(handlers)
	run := func(kind, id string) {
		t.Helper()
		_, err := handlers[kind](t.Context(), taskruntime.Job{Kind: kind, BusinessID: id})
		require.NoError(t, err)
	}
	assertLive := func(id uuid.UUID) {
		t.Helper()
		current, err := legacy.Model(t.Context(), live.Name, live.Protocol)
		require.NoError(t, err)
		require.Equal(t, id, current.ID)
	}
	run(pg.OnboardingKind, route.ID.String())
	run(pg.OnboardingKind, route.ID.String())
	assertLive(live.ID)
	review, err = store.ReviewOnboarding(t.Context(), route.ID)
	require.NoError(t, err)
	require.Len(t, review.Probes, 1)
	require.Equal(t, "pending", review.Probes[0].State)
	requestID := review.Probes[0].RequestID.String()
	run("ai.poll", requestID)
	run(pg.OnboardingKind, route.ID.String())
	assertLive(live.ID)
	run("ai.deliver", requestID)
	run(pg.OnboardingKind, route.ID.String())
	assertLive(next.ID)
	require.Equal(t, 1, sends)
	require.Equal(t, 1, polls)
}

func TestOnboardingReservesSharedQuotaForLiveTraffic(t *testing.T) {
	db, legacy, model, actor := fixture(t)
	entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	store := pg.New(db, actor, aigateway.Authority)
	route := domain.Route{ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(), Credential: uuid.New(), Group: uuid.NewString(), Protocol: model.Protocol, BaseURL: "https://8.8.8.8/v1", UpstreamModel: "supplier-model", Purchase: model.Price, Priority: 0}
	require.NoError(t, legacy.PublishRoute(t.Context(), route, []byte("test-original"), "fixture", 1, 100))
	require.NoError(t, db.Exec("UPDATE ai.route SET enabled=false WHERE model_id=? AND id<>?", model.ID, route.ID).Error)
	next := model
	next.ID = uuid.New()
	require.NoError(t, store.StageModel(t.Context(), next))
	candidate := route
	candidate.ID, candidate.ModelID = uuid.New(), next.ID
	in := application.Onboarding{Route: candidate, Scope: actor.ScopeID, Concurrency: 1, RPM: 100}
	require.NoError(t, store.PrepareOnboarding(t.Context(), in))
	review, err := store.ReviewOnboarding(t.Context(), candidate.ID)
	require.NoError(t, err)
	_, err = store.ConfirmOnboarding(t.Context(), candidate.ID, review.Plan.Credits, review.Plan.PurchaseMicros,
		func(uuid.UUID, uuid.UUID) ([]byte, string, error) { return []byte("test-candidate"), "fixture", nil })
	require.NoError(t, err)

	upstream := providerFunc(func(_ context.Context, _ application.Dispatch, _ func(json.RawMessage) error) (domain.Receipt, error) {
		t.Error("onboarding consumed the only slot of a shared live quota")
		return domain.Receipt{}, domain.ErrUnknown
	})
	runtime := &aigateway.Runtime{DB: db, Provider: upstream}
	handlers := map[string]taskruntime.Handler{}
	runtime.RegisterWorker(handlers)
	_, err = handlers[pg.OnboardingKind](t.Context(), taskruntime.Job{Kind: pg.OnboardingKind, BusinessID: candidate.ID.String()})
	require.NoError(t, err)
	review, err = store.ReviewOnboarding(t.Context(), candidate.ID)
	require.NoError(t, err)
	require.Equal(t, "failed", review.State)
	require.Empty(t, review.Probes)
	dispatched, err := store.Admit(t.Context(), call(t, model, actor))
	require.NoError(t, err)
	require.True(t, dispatched.Send)
	require.Equal(t, route.ID, dispatched.Route.ID)
}

// The staged model must pass its real protocol probe before a project can select the release.
func TestOnboardingArkEmbeddingRequiresSettledVector(t *testing.T) {
	ctx := t.Context()
	db, _, _, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	store := pg.New(db, actor, aigateway.Authority)
	selected := readPricePreset(t, store, "volcengine_ark", domain.EmbeddingModel)
	require.Equal(t, []string{domain.EmbeddingProtocol}, selected.Protocols)
	require.Len(t, selected.Snapshot, 64)
	m := domain.Model{ID: uuid.New(), PresetKey: selected.Key, Name: "embedding-" + uuid.NewString(), Protocol: domain.EmbeddingProtocol, Capability: domain.EmbeddingCapability, MaxInput: 8192, MaxOutput: 1, PurchaseCap: 10000}
	engine := gin.New()
	api := engine.Group("/api")
	session := api.Group("", func(c *gin.Context) { c.Set("principal", actor) })
	gatewayhttp.New(db, aigateway.Authority, nil, onboardingSealer{}).Register(api, session)
	cataloghttp.NewHandler(catalog.NewListModelsQuery(aigateway.Catalog{DB: db})).Register(session)
	post := func(path string, input any) *httptest.ResponseRecorder {
		t.Helper()
		body, err := json.Marshal(input)
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, path, bytes.NewReader(body))
		req.Header.Set("X-Creation-Scope", actor.ScopeID.String())
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		return rec
	}
	projectSeesModel := func() bool {
		t.Helper()
		cursor := ""
		for {
			req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/models?capability=text.embed&project_id="+project.String()+"&limit=200&cursor="+cursor, nil)
			rec := httptest.NewRecorder()
			engine.ServeHTTP(rec, req)
			require.Equal(t, http.StatusOK, rec.Code)
			var page cataloghttp.ModelPage
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &page))
			for _, item := range page.Items {
				if item.ID == m.ID {
					require.True(t, item.Available)
					require.Equal(t, m.Name, item.Key)
					require.Equal(t, m.Capability, item.Capability)
					return true
				}
			}
			if page.NextCursor == nil {
				return false
			}
			require.NotEqual(t, cursor, *page.NextCursor)
			cursor = *page.NextCursor
		}
	}
	require.False(t, projectSeesModel())
	in := application.Onboarding{Scope: actor.ScopeID, Concurrency: 2, RPM: 1000, Route: domain.Route{ID: uuid.New(), ModelID: m.ID, Supplier: uuid.New(), Group: uuid.NewString(), Protocol: m.Protocol, BaseURL: domain.EmbeddingBaseURL, UpstreamModel: domain.EmbeddingModel}}
	command := application.PrepareOnboardingInput{Model: m, Onboarding: in, ExpectedSnapshot: selected.Snapshot}
	command.Verification = application.ReadOnlyKeyVerification
	_, err := store.PrepareModelOnboarding(ctx, command)
	require.ErrorIs(t, err, domain.ErrProviderKeyCheckUnsupported)
	command.Verification = ""
	prepared := post("/api/ai/admin/onboarding", gatewayhttp.ModelPreparation{Model: m, ExpectedSnapshot: selected.Snapshot, RoutePreparation: gatewayhttp.RoutePreparation{Project: project, Route: gatewayhttp.RouteConnection{ID: in.Route.ID, ModelID: m.ID, Supplier: in.Route.Supplier, Protocol: m.Protocol}}})
	require.Equal(t, http.StatusCreated, prepared.Code, prepared.Body.String())
	var review pg.OnboardingReview
	require.NoError(t, json.Unmarshal(prepared.Body.Bytes(), &review))
	work, err := store.OnboardingWork(ctx, review.ID)
	require.NoError(t, err)
	require.Equal(t, work.Model.Price, work.Input.Route.Purchase)
	require.NotNil(t, work.Model.Price.Source)
	require.Equal(t, selected.Snapshot, work.Model.Price.Source.Snapshot)
	require.Equal(t, "per_million_embedding_input_tokens", work.Model.Price.Source.Unit)
	require.EqualValues(t, 700000, work.Model.Price.Input)
	require.Zero(t, work.Model.Price.Output+work.Model.Price.CacheRead+work.Model.Price.CacheWrite)
	require.Len(t, review.Plan.Probes, 1)
	require.False(t, review.Plan.ReadOnlyKey())
	require.Positive(t, review.Plan.Credits)
	confirmation := map[string]any{"key": "fixture-secret", "purchase_micros": review.Plan.PurchaseMicros}
	verify := "/api/ai/admin/onboarding/" + in.Route.ID.String() + "/verify"
	require.Equal(t, http.StatusUnprocessableEntity, post(verify, confirmation).Code)
	confirmation["confirm_trial"] = true
	confirmed := post(verify, confirmation)
	require.Equal(t, http.StatusAccepted, confirmed.Code, confirmed.Body.String())
	sends := 0
	upstream := provider.New(keyFixture{}, &http.Client{Transport: transportFunc(func(req *http.Request) (*http.Response, error) {
		require.Equal(t, "/api/v3/embeddings/multimodal", req.URL.Path)
		sends++
		var input struct {
			Model      string                        `json:"model"`
			Dimensions int                           `json:"dimensions"`
			Input      []struct{ Type, Text string } `json:"input"`
		}
		require.NoError(t, json.NewDecoder(req.Body).Decode(&input))
		require.Equal(t, domain.EmbeddingModel, input.Model)
		require.Equal(t, domain.EmbeddingDimensions, input.Dimensions)
		require.Len(t, input.Input, 1)
		require.Equal(t, "text", input.Input[0].Type)
		require.NotEmpty(t, input.Input[0].Text)
		v := make([]float32, domain.EmbeddingDimensions)
		v[1] = 1
		raw, err := json.Marshal(map[string]any{"id": "probe", "model": domain.EmbeddingModel, "data": map[string]any{"embedding": v}, "usage": map[string]any{"total_tokens": 10, "prompt_tokens": 10, "prompt_tokens_details": map[string]int{"text_tokens": 10, "image_tokens": 0}}})
		require.NoError(t, err)
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(raw))}, nil
	})}).WithLookup(func(context.Context, string, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("8.8.8.8")}, nil
	})
	handlers := map[string]taskruntime.Handler{}
	(&aigateway.Runtime{DB: db, Provider: upstream}).RegisterWorker(handlers)
	job := taskruntime.Job{Kind: pg.OnboardingKind, BusinessID: in.Route.ID.String()}
	for range 3 {
		_, err := handlers[pg.OnboardingKind](ctx, job)
		require.NoError(t, err)
	}
	review, err = store.ReviewOnboarding(ctx, in.Route.ID)
	require.NoError(t, err)
	require.Equal(t, "active", review.State)
	require.Equal(t, 1, sends)
	current, err := store.Model(ctx, m.Name, m.Protocol)
	require.NoError(t, err)
	require.Equal(t, m.ID, current.ID)
	require.True(t, projectSeesModel())
}

func TestRouteDeletionIsAtomicAndPreservesAdmittedAttempts(t *testing.T) {
	db, store, model, actor := fixture(t)
	ctx := t.Context()
	c := call(t, model, actor)
	dispatch, err := store.Admit(ctx, c)
	require.NoError(t, err)
	active := dispatch.Route.ID
	in := application.Onboarding{Route: domain.Route{ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(), Group: uuid.NewString(), Protocol: "chat", BaseURL: "https://8.8.8.8/v1", UpstreamModel: "pending-delete", Purchase: model.Price}, Scope: actor.ScopeID, Concurrency: 2, RPM: 10000}
	require.NoError(t, store.PrepareOnboarding(ctx, in))
	targets := []uuid.UUID{active, in.Route.ID}
	require.ErrorIs(t, store.DeleteRoutes(ctx, append(targets, uuid.New())), pg.ErrRouteNotFound)
	require.NoError(t, db.Exec("UPDATE ai.onboarding SET state='verifying' WHERE id=?", in.Route.ID).Error)
	require.ErrorIs(t, store.DeleteRoutes(ctx, targets), pg.ErrRouteVerifying)
	var enabled bool
	require.NoError(t, db.Raw("SELECT enabled FROM ai.route WHERE id=?", active).Row().Scan(&enabled))
	require.True(t, enabled)
	require.NoError(t, db.Exec("UPDATE ai.onboarding SET state='prepared' WHERE id=?", in.Route.ID).Error)
	require.ErrorIs(t, pg.New(db, actor, nil).DeleteRoutes(ctx, targets), domain.ErrForbidden)
	require.NoError(t, store.DeleteRoutes(ctx, targets))
	require.NoError(t, store.DeleteRoutes(ctx, targets))
	require.ErrorIs(t, store.PrepareOnboarding(ctx, in), domain.ErrConflict)
	retired := in
	retired.Route.ID = active
	require.ErrorIs(t, store.PrepareOnboarding(ctx, retired), domain.ErrConflict)
	var retained bool
	require.NoError(t, db.Raw("SELECT EXISTS(SELECT 1 FROM ai.attempt a JOIN ai.route r ON r.id=a.route_id WHERE a.id=? AND NOT r.enabled AND r.deleted_by=?)", dispatch.Attempt, actor.ID).Row().Scan(&retained))
	require.True(t, retained)
	_, err = store.ReviewOnboarding(ctx, in.Route.ID)
	require.ErrorIs(t, err, domain.ErrUnavailable)
	next, err := store.Admit(ctx, call(t, model, actor))
	require.NoError(t, err)
	require.NotEqual(t, active, next.Route.ID)
	require.NoError(t, store.DeleteRoutes(ctx, []uuid.UUID{next.Route.ID}))
}

func TestOnboardingConfigurationShowsActualProviderMetadata(t *testing.T) {
	_, store, model, actor := fixture(t)
	ctx := t.Context()
	in := application.Onboarding{
		Route: domain.Route{
			ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(),
			Group: uuid.NewString(), Protocol: "chat",
			BaseURL: "https://api.deepseek.com/v1", UpstreamModel: "display-only",
			Purchase: model.Price,
		},
		Scope: actor.ScopeID, Concurrency: 2, RPM: 10000,
	}
	require.NoError(t, store.PrepareOnboarding(ctx, in))
	review, err := store.ReviewOnboarding(ctx, in.Route.ID)
	require.NoError(t, err)
	var credentialID uuid.UUID
	_, err = store.ConfirmOnboarding(ctx, in.Route.ID, review.Plan.Credits, review.Plan.PurchaseMicros, func(_, credential uuid.UUID) ([]byte, string, error) {
		credentialID = credential
		return []byte("sealed-test-value"), "fixture", nil
	})
	require.NoError(t, err)
	configuration, err := store.Configuration(ctx)
	require.NoError(t, err)
	data, err := json.Marshal(configuration)
	require.NoError(t, err)
	type listing struct {
		ID          uuid.UUID `json:"id"`
		ProviderKey string    `json:"provider_key"`
		Upstream    string    `json:"upstream_model"`
	}
	type credentialListing struct {
		ID         uuid.UUID `json:"id"`
		SupplierID uuid.UUID `json:"supplier_id"`
		State      string    `json:"state"`
	}
	type quotaListing struct {
		Name        string `json:"name"`
		Concurrency int    `json:"concurrency"`
		RPM         int    `json:"rpm"`
	}
	var result struct {
		Credentials []credentialListing `json:"credentials"`
		Quotas      []quotaListing      `json:"quotas"`
		Onboarding  []listing           `json:"onboarding"`
		Routes      []struct {
			Route             domain.Route `json:"route"`
			PendingOnboarding bool         `json:"pending_onboarding"`
		} `json:"routes"`
	}
	require.NoError(t, json.Unmarshal(data, &result))
	require.Contains(t, result.Credentials, credentialListing{ID: credentialID, SupplierID: in.Route.Supplier, State: "active"})
	require.Contains(t, result.Quotas, quotaListing{Name: in.Route.Group, Concurrency: in.Concurrency, RPM: in.RPM})
	require.True(t, slices.ContainsFunc(result.Onboarding, func(row listing) bool {
		return row.ID == in.Route.ID && row.ProviderKey == "deepseek" && row.Upstream == in.Route.UpstreamModel
	}))
	var pending, bound int
	for _, row := range result.Routes {
		if row.Route.ModelID != model.ID {
			continue
		}
		if row.Route.ID == in.Route.ID {
			require.True(t, row.PendingOnboarding)
			pending++
		} else {
			require.False(t, row.PendingOnboarding)
			bound++
		}
	}
	require.Equal(t, 1, pending)
	require.Equal(t, 2, bound)
}

func TestOnboardingConfigurationProjectsFlatSupplierTokenRates(t *testing.T) {
	db, _, _, actor := fixture(t)
	// This test enables every global supplier alias. Keep those releases inside the
	// fixture transaction so other onboarding tests start with their own catalogue.
	db = db.Begin()
	require.NoError(t, db.Error)
	t.Cleanup(func() { require.NoError(t, db.Rollback().Error) })
	store := pg.New(db, actor, fixtureAuthority)
	ctx := t.Context()
	configuration, err := store.Configuration(t.Context())
	require.NoError(t, err)
	data, err := json.Marshal(configuration)
	require.NoError(t, err)
	type preset struct {
		Key    string   `json:"key"`
		Name   string   `json:"onboarding_name"`
		Modes  []string `json:"modes"`
		Fields []struct {
			domain.Parameter
			Field string `json:"field"`
		} `json:"fields"`
		Quick       *struct{}           `json:"quick_onboarding"`
		Adapter     string              `json:"adapter"`
		Upstream    string              `json:"upstream"`
		Currency    string              `json:"currency"`
		BaseURL     string              `json:"base_url"`
		Capability  string              `json:"capability"`
		Source      string              `json:"price_source_url"`
		FX          string              `json:"price_fx"`
		RawRate     json.RawMessage     `json:"official_price"`
		TokenPrice  map[string]int64    `json:"token_price"`
		FlatPrice   *int64              `json:"request_micros"`
		VideoQuote  json.RawMessage     `json:"video_estimate"`
		TextTariff  *domain.TextTariff  `json:"text_tariff"`
		MediaTariff *domain.MediaTariff `json:"media_tariff"`
		Observed    string              `json:"official_price_observed_on"`
	}
	var result struct {
		Presets []preset `json:"model_presets"`
	}
	require.NoError(t, json.Unmarshal(data, &result))
	require.Len(t, result.Presets, 88)
	for index, upstream := range []string{"deepseek-flash", "deepseek-v4-pro", "gpt-6-luna", "gpt-image-2.5-flare", "gpt-image-2.5-sunburst", "doubao-seedance-2-0-mini-260615"} {
		require.Equal(t, upstream, result.Presets[index].Upstream)
	}
	var generationPresets []preset
	supplierRates := map[string]preset{}
	for _, row := range result.Presets {
		supplierRates[row.Adapter+"/"+row.Upstream] = row
		var official map[string]any
		require.NoError(t, json.Unmarshal(row.RawRate, &official), row.Upstream)
		require.NotEmpty(t, official, row.Upstream)
		require.NotEmpty(t, row.Observed, row.Upstream)
		require.True(t, strings.HasPrefix(row.Source, "https://"), row.Upstream)
		if row.Currency == "USD" {
			require.Equal(t, "6.7075", row.FX, row.Upstream)
		}
		if row.Capability == domain.EmbeddingCapability {
			require.Equal(t, domain.EmbeddingModel, row.Upstream)
			require.EqualValues(t, 700000, row.TokenPrice["input"])
			require.Zero(t, row.TokenPrice["output"])
			continue
		}
		generationPresets = append(generationPresets, row)
		protocol := "chat"
		if row.Capability != "text.generate" {
			protocol = "media"
			require.True(t, slices.ContainsFunc(provider.MediaDriverOptions(), func(driver provider.MediaDriverOption) bool {
				_, supported := driver.Parameters[row.Capability]
				return supported && driver.Key == row.Adapter && driver.BaseURL == row.BaseURL
			}), row.Upstream)
		}
		require.True(t, slices.ContainsFunc(application.KeyEndpoints(), func(endpoint application.KeyEndpoint) bool {
			return endpoint.Provider == row.Adapter && endpoint.BaseURL == row.BaseURL &&
				(!endpoint.MediaOnly || protocol == "media")
		}), row.Upstream)
		require.True(t, row.FlatPrice != nil || row.TokenPrice != nil || row.TextTariff != nil || row.MediaTariff != nil ||
			len(row.VideoQuote) > 0 && string(row.VideoQuote) != "null", "%s/%s has no executable billing contract", row.Adapter, row.Upstream)
		if row.TextTariff != nil || row.MediaTariff != nil {
			require.NotEmpty(t, row.Observed)
			require.NoError(t, (domain.Price{TextTariff: row.TextTariff, MediaTariff: row.MediaTariff, Currency: row.Currency, FX: "1", Multiplier: "1", Discount: "1"}).Validate(), row.Upstream)
		}
	}
	for _, tt := range []struct {
		upstream string
		price    map[string]int64
	}{
		{"doubao-seed-2-1-pro-260915", map[string]int64{"input": 6_000_000, "cache_read": 1_200_000, "output": 30_000_000}},
		{"doubao-seed-2-1-lite-260915", map[string]int64{"input": 800_000, "cache_read": 160_000, "output": 2_700_000}},
		{"doubao-seed-2-1-turbo-260628", map[string]int64{"input": 3_000_000, "cache_read": 600_000, "output": 15_000_000}},
		{"kimi-k3-1-pro-261024", map[string]int64{"input": 13_000_000, "cache_read": 1_300_000, "output": 68_000_000}},
	} {
		row := supplierRates["volcengine_ark/"+tt.upstream]
		require.Equal(t, "CNY", row.Currency, tt.upstream)
		require.Equal(t, tt.price, row.TokenPrice, tt.upstream)
	}
	deepseek, found := supplierRates["deepseek/deepseek-v4-pro"]
	require.True(t, found)
	require.Nil(t, deepseek.TokenPrice)
	require.NotNil(t, deepseek.TextTariff)
	require.Equal(t, "13.5", deepseek.TextTariff.OffPeak.Output)
	character := supplierRates["volcengine_ark/doubao-seed-character-251128"].TextTariff
	require.NotNil(t, character)
	require.EqualValues(t, 32001, character.Tiers[1].FromInput)
	require.EqualValues(t, 96000, character.MaxInput)
	arkFlash := supplierRates["volcengine_ark/deepseek-v4-1-flash-260910"].TextTariff
	require.NotNil(t, arkFlash)
	require.Equal(t, "ark_weekday_cn", arkFlash.Schedule)
	require.Equal(t, "0.02", arkFlash.OffPeak.CacheRead)
	require.Equal(t, domain.ArkImagePixels, supplierRates["volcengine_ark/doubao-seedream-5-0-pro-260628"].MediaTariff.Meter)
	seedream := supplierRates["volcengine_ark/doubao-seedream-5-5-261028"]
	require.NotNil(t, seedream.MediaTariff)
	require.Equal(t, domain.ArkImagePixels, seedream.MediaTariff.Meter)
	require.Len(t, seedream.MediaTariff.Image.Tiers, 3)
	cost, err := (domain.Price{Currency: seedream.Currency, FX: "1", Multiplier: "1", Discount: "1", MediaTariff: seedream.MediaTariff}).Cost(domain.Usage{ImagePixels: [32]int64{2610000}})
	require.NoError(t, err)
	require.EqualValues(t, 130000, cost)
	require.Equal(t, domain.OriginalAudioSeconds, supplierRates["volcengine_speech/seed-audio-1.0"].MediaTariff.Meter)
	require.Equal(t, domain.SpeechCharacters, supplierRates["volcengine_speech/seed-tts-2.0"].MediaTariff.Meter)
	require.Equal(t, "xai", supplierRates["vercel/spacexai/grok-4.20-reasoning"].TextTariff.VercelProvider)
	for id, rates := range map[string][]string{"gpt-6.2-astra": {"8", "40", "16", "60"}, "gpt-6.2-sol": {"2", "10", "4", "15"}} {
		tariff := supplierRates["openai/"+id].TextTariff
		require.NotNil(t, tariff)
		require.Len(t, tariff.Tiers, 2)
		short, long := tariff.Tiers[0], tariff.Tiers[1]
		require.EqualValues(t, 272001, long.FromInput)
		require.Equal(t, rates, []string{short.Input, short.Output, long.Input, long.Output})
	}
	for key, meter := range map[string]string{
		"openai/gpt-image-2.6-flare":                               domain.ImageTokens,
		"openai/gpt-image-2.6-sunburst":                            domain.ImageTokens,
		"openai/gpt-image-2.5-flare":                               domain.ImageTokens,
		"openai/gpt-image-2.5-sunburst":                            domain.ImageTokens,
		"openrouter/openai/gpt-image-2":                            domain.ReportedImageAmount,
		"openrouter/google/gemini-3.1-flash-image":                 domain.ReportedImageAmount,
		"vercel/openai/gpt-image-2.5-sunburst":                     domain.ReportedImageAmount,
		"vercel/google/gemini-3.1-flash-image":                     domain.ReportedImageAmount,
		"volcengine_motion/jimeng_dreamactor_m20_gen_video":        domain.OutputVideoSeconds,
		"volcengine_avatar/jimeng_realman_avatar_picture_omni_v15": domain.OutputVideoSeconds,
	} {
		row := supplierRates[key]
		require.NotNil(t, row.MediaTariff, key)
		require.Equal(t, meter, row.MediaTariff.Meter, key)
		require.True(t, row.MediaTariff.MatchesAdapter(row.Adapter), key)
	}

	for _, adapter := range []string{"vercel", "openrouter"} {
		flat := supplierRates[adapter+"/anthropic/claude-sonnet-4.6"]
		require.Equal(t, "USD", flat.Currency)
		require.Equal(t, map[string]int64{"input": 3_000_000, "output": 15_000_000, "cache_read": 300_000, "cache_write": 3_750_000}, flat.TokenPrice)
		sol := supplierRates[adapter+"/openai/gpt-6.1-sol"]
		require.Nil(t, sol.TokenPrice)
		require.NotNil(t, sol.TextTariff)
		require.EqualValues(t, 272001, sol.TextTariff.Tiers[1].FromInput)
	}
	var tiers bool
	require.NoError(t, db.Raw(`SELECT jsonb_exists(official_price,'input_tiers') AND official_price_observed_on IS NOT NULL
FROM catalog.model_price_preset WHERE adapter_key='vercel' AND provider_model_id='openai/gpt-6.1-sol'`).Row().Scan(&tiers))
	require.True(t, tiers)

	// Exercise the saved catalogue through the same storage operations used by
	// onboarding. The verifier records calls without reaching a supplier.
	mac := testProviderKeyMAC(t)
	checks := make(map[string]map[string]bool)
	require.Len(t, generationPresets, 87)
	for _, row := range generationPresets {
		t.Run(row.Adapter+"/"+row.Upstream, func(t *testing.T) {
			var routeID uuid.UUID
			if row.Quick != nil {
				review, err := store.PrepareFromPreset(ctx, domain.QuickOnboardingInput{
					PresetKey: row.Key, ScopeID: actor.ScopeID, ProjectID: uuid.New(),
				})
				require.NoError(t, err)
				routeID = review.ID
				require.True(t, review.Plan.ReadOnlyKey())
			} else {
				price := domain.Price{
					Currency: row.Currency, FX: row.FX, Multiplier: "1", Discount: "1",
					TextTariff: row.TextTariff, MediaTariff: row.MediaTariff,
				}
				if price.TextTariff == nil && price.MediaTariff == nil {
					price.Input, price.Output, price.CacheRead = row.TokenPrice["input"], row.TokenPrice["output"], row.TokenPrice["cache_read"]
					price.CacheWrite = price.Input
					if rate, ok := row.TokenPrice["cache_write"]; ok {
						price.CacheWrite = rate
					}
					if row.FlatPrice != nil {
						price.Request = *row.FlatPrice
					}
				}
				model := domain.Model{
					ID: uuid.New(), PresetKey: row.Key, Name: row.Name, Protocol: "chat",
					Price: price, MaxInput: 32768, MaxOutput: 4096, PurchaseCap: 10_000_000,
				}
				if price.TextTariff != nil && price.TextTariff.MaxInput > 0 {
					model.MaxInput = min(model.MaxInput, price.TextTariff.MaxInput)
				}
				supplier := uuid.NewSHA1(actor.ScopeID, []byte(row.Adapter))
				route := domain.Route{
					ID: uuid.New(), ModelID: model.ID, Supplier: supplier, Group: row.Adapter + "/" + supplier.String(),
					BaseURL: row.BaseURL, UpstreamModel: row.Upstream, Protocol: model.Protocol, Purchase: price,
				}
				if row.Capability != "text.generate" {
					model.Protocol, route.Protocol = "media", "media"
					model.Capability, model.Modes, model.OutputPolicy = row.Capability, row.Modes, "provider_success_v1"
					spec, ok := catalogdomain.GetAdapterSpec(row.Adapter)
					require.True(t, ok)
					driver := catalogdomain.ProviderConfig{
						AdapterKey: row.Adapter, BaseURL: row.BaseURL, Region: spec.AllowedRegion,
						Capabilities:   []string{strings.TrimSuffix(row.Capability, ".generate")},
						TimeoutSeconds: 60, ConcurrencyLimit: 2, RateLimitPerMin: 30,
					}
					route.DriverConfig, err = json.Marshal(driver)
					require.NoError(t, err)
					model.Parameters = make(map[string]domain.Parameter)
					for _, field := range row.Fields {
						if slices.Contains(driver.ParameterFields(row.Capability), field.Field) {
							model.Parameters[field.Field] = field.Parameter
						}
					}
				}
				if price.MediaTariff != nil && (price.MediaTariff.ArkAudio != nil || price.MediaTariff.Image != nil) {
					model.PurchaseCap, err = price.UpperCost(model.MaxInput, model.MaxOutput)
					require.NoError(t, err)
				}
				require.NoError(t, store.StageModel(ctx, model))
				require.NoError(t, store.PrepareOnboarding(ctx, application.Onboarding{
					Scope: actor.ScopeID, Route: route, Concurrency: 2, RPM: 30, Verification: application.ReadOnlyKeyVerification,
				}))
				routeID = route.ID
			}
			_, err := store.ConfirmProviderAccess(ctx, routeID, 0, 0, mac, actor.ScopeID.String(),
				func(_ context.Context, route domain.Route, _ string) ([]string, error) {
					endpoint, ok := application.KeyEndpointFor(route)
					require.True(t, ok)
					require.Equal(t, row.Adapter, endpoint.Provider)
					if checks[endpoint.Provider] == nil {
						checks[endpoint.Provider] = make(map[string]bool)
					}
					grant := endpoint.BaseURL + "/" + route.Protocol + "/" + route.UpstreamModel
					require.False(t, checks[endpoint.Provider][grant], "repeated discovery for an identical grant")
					checks[endpoint.Provider][grant] = true
					return []string{route.UpstreamModel}, nil
				},
				func(uuid.UUID, uuid.UUID) ([]byte, string, error) {
					return []byte("catalog-test-value"), "fixture", nil
				},
			)
			require.NoError(t, err)
			review, err := store.ReviewOnboarding(ctx, routeID)
			require.NoError(t, err)
			require.True(t, review.Available)
			require.Zero(t, review.Plan.Credits)
			require.Empty(t, review.Plan.Probes)
		})
	}
	require.Len(t, checks, 8)
	for adapter, count := range checks {
		require.NotEmpty(t, count, adapter)
	}
	var published, usingSupplierPrice int64
	require.NoError(t, db.Raw(`SELECT count(*),
 count(*) FILTER (WHERE m.document->'price'=r.document->'purchase')
FROM ai.available_model m
JOIN ai.route_current r ON r.id=m.route_id
JOIN ai.onboarding o ON o.id=m.route_id
WHERE o.document->>'scope_id'=?`, actor.ScopeID.String()).Row().Scan(&published, &usingSupplierPrice))
	require.EqualValues(t, len(generationPresets), published, "same-name models from different suppliers must coexist")
	require.EqualValues(t, published, usingSupplierPrice, "default sale terms must match procurement")
}

func TestOnboardingConfigurationExcludesHistoricalLocalSpeech(t *testing.T) {
	db, store, model, actor := fixture(t)
	legacy := model
	legacy.ID, legacy.Protocol = uuid.New(), "local"
	legacy.Name = "local/whisper-" + legacy.ID.String()
	data, err := json.Marshal(legacy)
	require.NoError(t, err)
	require.NoError(t, db.Exec("INSERT INTO ai.model (id,name,document,enabled) VALUES (?,?,?::jsonb,true)", legacy.ID, legacy.Name, string(data)).Error)

	configuration, err := store.Configuration(t.Context())
	require.NoError(t, err)
	raw, err := json.Marshal(configuration["models"])
	require.NoError(t, err)
	require.NotContains(t, string(raw), legacy.Name)

	_, err = application.Prepare(legacy, actor.ID, actor.ScopeID, uuid.Nil, uuid.Nil, "retired-local", "transcription", nil)
	require.ErrorIs(t, err, domain.ErrInvalid)
}

func routePreparation(in application.Onboarding) gatewayhttp.RoutePreparation {
	r := in.Route
	return gatewayhttp.RoutePreparation{Route: gatewayhttp.RouteConnection{ID: r.ID, ModelID: r.ModelID, Supplier: r.Supplier, Protocol: r.Protocol, BaseURL: r.BaseURL, UpstreamModel: r.UpstreamModel, Purchase: r.Purchase, Priority: r.Priority, DriverConfig: r.DriverConfig}, Project: in.Project, Replacement: in.Replacement, Verification: in.Verification, MediaTests: in.MediaTests, CredentialRoute: in.CredentialRoute}
}
