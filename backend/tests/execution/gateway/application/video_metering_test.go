package application_test

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestPrepareWithVideoMeterPreservesSeedanceQuoteBound(t *testing.T) {
	preset := domain.ArkQuickOnboarding{
		Resolution: "720p", Ratio: "16:9", TestDurationSeconds: 5,
		TestPrompt: "A ceramic cup on a windowsill.", SaleMicrosPerMillion: 23_000_000,
	}
	model, _, input, err := preset.SeedanceDraft("mini", "Seedance 2.0 Mini", domain.ArkVideoEstimateProfile{
		FramesPerSecond: 24, PixelsPerToken: 1024, MinOutputSeconds: 4, MaxOutputSeconds: 15,
		Resolutions: map[string]domain.ArkVideoEstimateRate{
			"720p": {
				CNYPerMillionWithoutVideo: 23,
				Geometries:                map[string]domain.VideoGeometry{"16:9": {Width: 1280, Height: 720}},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	actor, scope, project := uuid.New(), uuid.New(), uuid.New()
	local, err := application.Prepare(model, actor, scope, project, uuid.Nil, "quote", "creation", raw)
	if err != nil {
		t.Fatal(err)
	}
	called := false
	remote, err := application.PrepareWithVideoMeter(model, actor, scope, project, uuid.Nil, "quote", "creation", raw, func(terms domain.VideoTokenTerms) (int64, error) {
		called = true
		if terms.Seconds != 5 || terms.Geometry != (domain.VideoGeometry{Width: 1280, Height: 720}) ||
			terms.FramesPerSecond != 24 || terms.PixelsPerToken != 1024 || terms.MaximumTokens != 324000 {
			t.Errorf("unexpected metering terms: %+v", terms)
		}
		return 108000, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	credits, err := remote.ReservationCredits()
	if !called || err != nil || credits != 25 || remote.Limit != 75 ||
		remote.EstimatedVideoTokens != local.EstimatedVideoTokens || remote.Limit != local.Limit || remote.Hash != local.Hash {
		t.Fatalf("metered estimate or approval bound changed: called=%t estimate=%d credits=%d limit=%d, error=%v", called, remote.EstimatedVideoTokens, credits, remote.Limit, err)
	}
	_, err = application.PrepareWithVideoMeter(model, actor, scope, project, uuid.Nil, "quote", "creation", raw, func(terms domain.VideoTokenTerms) (int64, error) {
		return terms.MaximumTokens + 1, nil
	})
	if !errors.Is(err, domain.ErrInvalid) {
		t.Fatalf("out-of-bounds estimate error = %v", err)
	}
}
