package application_test

import (
	"encoding/json"

	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestPreparePreservesSeedanceQuoteBound(t *testing.T) {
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
	preview, err := application.PreviewMedia(model, project, raw)
	if err != nil {
		t.Fatal(err)
	}
	for _, call := range []domain.Call{local, preview} {
		credits, err := call.ReservationCredits()
		if err != nil || credits != 25 || call.EstimatedVideoTokens != 108000 || call.Limit != 75 {
			t.Fatalf("tokens %d, credits %d, bound %d, err %v", call.EstimatedVideoTokens, credits, call.Limit, err)
		}
	}
}
