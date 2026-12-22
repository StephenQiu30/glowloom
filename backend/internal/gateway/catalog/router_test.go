package catalog_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/adapter"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

func TestDiscoverOpenAICompatibleAndNonListingPresets(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "Bearer sk-down" {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		if r.Header.Get("Authorization") != "Bearer sk-live-key" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"message":"invalid api key"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"data": [
				{"id": "anthropic/claude-sonnet-4", "context_length": 200000, "pricing": {"prompt": "0.000003", "completion": "0.000015"}},
				{"id": "brand-new-unlisted-model-2026", "context_length": 128000}
			]
		}`))
	}))
	defer srv.Close()

	client := adapter.NewFencedClient(true)
	client.OverrideTransport = srv.Client().Transport
	disc := catalog.NewDiscoverer(client)

	// Custom OpenAI-compatible provider must return live models including brand-new unlisted ones!
	res, err := disc.FetchModels(context.Background(), catalog.DiscoveryRequest{
		PresetID:     "compatible",
		APIFormat:    model.APIFormatOpenAI,
		BaseURL:      srv.URL + "/v1",
		Secret:       model.CredentialSecret{APIKey: "sk-live-key"},
		AllowPrivate: true,
	})
	if err != nil {
		t.Fatalf("fetch models: %v", err)
	}
	if !res.Verified || res.Source != "live" || len(res.Models) != 2 {
		t.Fatalf("unexpected discovery result: %+v", res)
	}
	if res.Models[0].PriceReference == nil || res.Models[0].PriceReference.InputPerMillion != 3 {
		t.Fatalf("expected parsed USD/M pricing 3, got %+v", res.Models[0].PriceReference)
	}

	// Auth failure must fail fast (401).
	_, err = disc.FetchModels(context.Background(), catalog.DiscoveryRequest{
		PresetID:     "compatible",
		APIFormat:    model.APIFormatOpenAI,
		BaseURL:      srv.URL + "/v1",
		Secret:       model.CredentialSecret{APIKey: "sk-bad"},
		AllowPrivate: true,
	})
	if err == nil {
		t.Fatalf("expected 401 auth error")
	}

	req := catalog.DiscoveryRequest{PresetID: "deepseek", BaseURL: srv.URL, Secret: model.CredentialSecret{APIKey: "sk-live-key"}, AllowPrivate: true}
	if live, e := disc.FetchModels(context.Background(), req); e != nil || len(live.Models) != 2 {
		t.Fatalf("unexpected preset additions: %+v %v", live, e)
	}
	req.Secret.APIKey = "sk-down"
	if down, e := disc.FetchModels(context.Background(), req); e == nil || len(down.Models) != 0 {
		t.Fatalf("failed discovery leaked models: %+v %v", down, e)
	}

	musicRes, err := disc.FetchModels(context.Background(), catalog.DiscoveryRequest{
		PresetID:  "volcengine_music",
		APIFormat: model.APIFormatVolcengineMusic,
		Secret:    model.CredentialSecret{AccessKeyID: "AK123", SecretAccessKey: "SK456"},
	})
	if err != nil {
		t.Fatalf("music discovery: %v", err)
	}
	if !musicRes.SupportsManualModels || musicRes.Verified || len(musicRes.Models) != 0 {
		t.Fatalf("expected manual support only for volcengine_music")
	}
}

func TestRouterThreeLevelCooldownAndVariantResolution(t *testing.T) {
	router := catalog.NewRouter(nil)
	ctx := context.Background()

	routeA := model.LogicalModelRoute{
		ID:              uuid.New(),
		ChannelID:       uuid.New(),
		ChannelEnabled:  true,
		UpstreamModelID: "seedance-default",
		Priority:        0,
		Weight:          100,
		Enabled:         true,
		Variants: []model.ChannelModelVariant{
			{Selector: map[string]string{"vquality": "720p"}, UpstreamModelID: "seedance-720p", Enabled: true},
		},
	}
	routeB := model.LogicalModelRoute{
		ID:              uuid.New(),
		ChannelID:       uuid.New(),
		ChannelEnabled:  true,
		UpstreamModelID: "seedance-1080p-fallback",
		Priority:        1,
		Weight:          100,
		Enabled:         true,
		Variants: []model.ChannelModelVariant{
			{Selector: map[string]string{"vquality": "1080p"}, UpstreamModelID: "seedance-1080p", Enabled: true},
		},
	}
	cred1 := model.Credential{ID: uuid.New(), State: model.CredentialActive, Weight: 100, MaxConcurrency: 2, RPMLimit: 10}
	cred2 := model.Credential{ID: uuid.New(), State: model.CredentialActive, Weight: 100, MaxConcurrency: 2, RPMLimit: 10}

	// Variant matching: requesting 1080p must skip routeA (720p only) and pick routeB.
	chosen, leaseID, grp, err := router.Select(ctx, []catalog.Candidate{
		{Route: routeA, Credential: cred1},
		{Route: routeB, Credential: cred2},
	}, model.RouteIntent{Options: map[string]string{"vquality": "1080p"}}, nil, nil, time.Minute)
	if err != nil {
		t.Fatalf("select 1080p: %v", err)
	}
	defer router.Release(ctx, grp, leaseID)
	if chosen.Route.ID != routeB.ID {
		t.Fatalf("expected routeB for 1080p, got %s", chosen.Route.ID)
	}
	if resolved := catalog.ResolveVariant(chosen.Route, map[string]string{"vquality": "1080p"}); resolved != "seedance-1080p" {
		t.Fatalf("expected seedance-1080p, got %s", resolved)
	}

	// 404 cools down only (cred1, routeA), NOT cred1 on another route!
	routeOther := routeA
	routeOther.ID = uuid.New()
	router.RecordFailure(ctx, routeA, cred1, 404, 0)
	if !router.IsBlocked(ctx, routeA, cred1) {
		t.Fatalf("expected routeA+cred1 blocked after 404")
	}
	if router.IsBlocked(ctx, routeOther, cred1) {
		t.Fatalf("404 on routeA must not block routeOther on same cred1")
	}

	// 401 cools down cred1 globally, leaving cred2 healthy.
	router.RecordFailure(ctx, routeA, cred1, 401, 0)
	if !router.IsBlocked(ctx, routeOther, cred1) {
		t.Fatalf("expected cred1 blocked globally after 401")
	}
	if router.IsBlocked(ctx, routeOther, cred2) {
		t.Fatalf("401 on cred1 must not block cred2")
	}
}
