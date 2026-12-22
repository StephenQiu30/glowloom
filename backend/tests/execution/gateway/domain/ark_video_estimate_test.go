package domain_test

import (
	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestArkVideoEstimateFloorsPerOutputAndRoundsAfterCounting(t *testing.T) {
	profile := domain.ArkVideoEstimateProfile{
		FramesPerSecond: 24, PixelsPerToken: 1024,
		ReferenceFloorNumerator: 2, ReferenceFloorDenominator: 3,
		MinReferenceSeconds: 2, MaxReferenceSeconds: 30,
		MinOutputSeconds: 4, MaxOutputSeconds: 30,
		Resolutions: map[string]domain.ArkVideoEstimateRate{
			"720p": {
				CNYPerMillionWithoutVideo: 70, CNYPerMillionWithVideo: 42,
				Geometries: map[string]domain.VideoGeometry{"16:9": {Width: 1280, Height: 720}},
			},
		},
	}
	for _, tc := range []struct {
		name                     string
		reference, output, count int64
		amount                   string
	}{
		{"console 720p reference floor", 5, 15, 1, "22.68"},
		{"no reference", 0, 5, 1, "7.56"},
		{"minimum reference applied separately", 2, 4, 2, "12.70"},
		{"rounding after total", 15, 15, 3, "81.65"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := profile.Estimate(domain.ArkVideoEstimateInput{
				Resolution: "720p", Ratio: "16:9",
				ReferenceSeconds: tc.reference, OutputSeconds: tc.output, Count: tc.count,
			})
			if err != nil || got.AmountCNY != tc.amount {
				t.Fatalf("Estimate() = %+v, %v; want amount %s", got, err, tc.amount)
			}
		})
	}
}

func TestArkVideoPublishedRatePricesTheSelectedResolutionAndReference(t *testing.T) {
	profile := domain.ArkVideoEstimateProfile{
		FramesPerSecond: 24, PixelsPerToken: 1024, ReferenceFloorNumerator: 2, ReferenceFloorDenominator: 3,
		MinReferenceSeconds: 2, MaxReferenceSeconds: 30, MinOutputSeconds: 4, MaxOutputSeconds: 30,
		Resolutions: map[string]domain.ArkVideoEstimateRate{
			"720p":  {CNYPerMillionWithoutVideo: 70, CNYPerMillionWithVideo: 42, Geometries: map[string]domain.VideoGeometry{"16:9": {Width: 1280, Height: 720}}},
			"1080p": {CNYPerMillionWithoutVideo: 77, CNYPerMillionWithVideo: 46, Geometries: map[string]domain.VideoGeometry{"16:9": {Width: 1920, Height: 1080}}},
		},
	}
	onboard := domain.ArkQuickOnboarding{Resolution: "720p", Ratio: "16:9", TestPrompt: "test", TestDurationSeconds: 5}
	model, price, _, err := onboard.SeedanceDraft("ark", "doubao-seedance-2-5-260628", profile)
	if err != nil {
		t.Fatal(err)
	}
	in := domain.MediaInput{Mode: "omni_reference", Params: map[string]any{"resolution": "1080p", "ratio": "16:9", "duration": float64(5)},
		References: []domain.Reference{{Role: "reference_video", DurationMS: 4500}}}
	terms, err := model.VideoTokenTerms(in)
	if err != nil {
		t.Fatal(err)
	}
	tokens, err := terms.Estimate()
	if err != nil || tokens != 461700 {
		t.Fatalf("1080p forecast = %d, %v", tokens, err)
	}
	amount, err := price.Cost(in.VideoUsage(459000))
	if err != nil || amount != 21114000 {
		t.Fatalf("1080p with video receipt = %d, %v", amount, err)
	}
}

func TestSeedance25FrameGeometryUsesTheFrozenFirstFrame(t *testing.T) {
	profile := domain.ArkVideoEstimateProfile{
		FramesPerSecond: 24, PixelsPerToken: 1024, MinOutputSeconds: 4, MaxOutputSeconds: 30,
		Resolutions: map[string]domain.ArkVideoEstimateRate{
			"720p": {CNYPerMillionWithoutVideo: 70, Geometries: map[string]domain.VideoGeometry{
				"16:9": {Width: 1280, Height: 720},
				"3:4":  {Width: 834, Height: 1112},
			}},
		},
	}
	preset := domain.ArkQuickOnboarding{Resolution: "720p", Ratio: "16:9", TestDurationSeconds: 5, TestPrompt: "sample"}
	model, _, _, err := preset.SeedanceDraft("ark", "doubao-seedance-2-5-260628", profile)
	if err != nil {
		t.Fatal(err)
	}
	in := domain.MediaInput{Mode: "image2video", Params: map[string]any{"resolution": "720p", "duration": float64(5)},
		References: []domain.Reference{{Role: "first_frame", Geometry: &domain.VideoGeometry{Width: 900, Height: 1200}}}}
	terms, err := model.VideoTokenTerms(in)
	if err != nil || terms.Geometry != (domain.VideoGeometry{Width: 834, Height: 1112}) {
		t.Fatalf("adaptive estimate = %+v, %v", terms, err)
	}
	in.References[0].Role = "last_frame"
	if model.ValidateVideoInput(uuid.New(), in, false) == nil {
		t.Fatal("accepted a last frame without a first frame")
	}
}
