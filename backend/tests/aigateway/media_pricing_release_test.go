package aigateway_test

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

func TestReleasedSeedanceReviewedMinimums(t *testing.T) {
	cells := 0
	for _, tc := range []struct {
		upstream                  string
		maxSeconds, width, height int64
	}{{seedance20, 15, 864, 496}, {"doubao-seedance-2-5-260628", 30, 854, 480}, {"doubao-seedance-2-6-261215", 30, 0, 0}} {
		f := mediaReviews(t, tc.upstream)
		m := f.publishMedia(t.Context(), t)
		v := m.VideoMetering
		require.Equal(t, domain.VideoGeometry{Width: tc.width, Height: tc.height}, v.Resolutions["480p"]["16:9"])
		require.EqualValues(t, 24, v.FramesPerSecond)
		require.EqualValues(t, 1024, v.PixelsPerToken)
		for _, res := range []string{"480p", "720p", "1080p", "4k"} {
			for _, ratio := range []string{"16:9", "4:3", "1:1", "21:9"} {
				if res == "480p" && tc.width == 0 {
					require.NotContains(t, v.Resolutions, res)
					continue
				}
				size := v.Resolutions[res][ratio]
				for s := int64(4); s <= tc.maxSeconds; s++ {
					got, err := v.ReferenceTable.Minimum(res, ratio, s)
					require.NoError(t, err)
					// Independent check of the reviewed calculator rows, not a fallback for missing data.
					want := ((s+(s*2+2)/3)*size.Width*size.Height*24 + 512) / 1024
					require.Equal(t, want, got, "%s %s %s %ds", tc.upstream, res, ratio, s)
					cells++
				}
				_, err := v.ReferenceTable.Minimum(res, ratio, tc.maxSeconds+1)
				require.ErrorIs(t, err, domain.ErrInvalid)
			}
		}
		if tc.upstream == "doubao-seedance-2-6-261215" {
			in := domain.MediaInput{Model: m.Name, Mode: "omni_reference", Params: map[string]any{"resolution": "720p", "duration": float64(15), "ratio": "16:9"}, References: []domain.Reference{{Role: "reference_video", DurationMS: 5000}}}
			terms, err := m.VideoTokenTerms(in)
			require.NoError(t, err)
			qty, err := terms.Estimate()
			require.NoError(t, err)
			require.EqualValues(t, 540000, qty)
			amount, err := m.Price.Cost(in.VideoUsage(qty))
			require.NoError(t, err)
			require.EqualValues(t, 22680000, amount)
			credits, err := domain.Credits(amount)
			require.NoError(t, err)
			require.EqualValues(t, 227, credits)
		}
		if tc.upstream != seedance20 {
			continue
		}
		for _, sample := range []struct{ ms, tokens, micros int64 }{{0, 108000, 4968000}, {2000, 194400, 5443200}, {6000, 237600, 6652800}, {6250, 243000, 6804000}} {
			in := domain.MediaInput{Model: m.Name, Mode: "text2video", Params: map[string]any{"resolution": "720p", "duration": float64(5), "ratio": "16:9"}}
			if sample.ms > 0 {
				in.Mode = "omni_reference"
				in.References = []domain.Reference{{Role: "reference_video", DurationMS: sample.ms}}
			}
			terms, err := m.VideoTokenTerms(in)
			require.NoError(t, err)
			qty, err := terms.Estimate()
			require.NoError(t, err)
			require.Equal(t, sample.tokens, qty)
			micros, err := m.Price.Cost(in.VideoUsage(qty))
			require.NoError(t, err)
			require.Equal(t, sample.micros, micros)
		}
	}
	require.Equal(t, 948, cells)
}

func TestReleasedSeedanceNeedsCompletionTokens(t *testing.T) {
	f := mediaReviews(t, seedance20)
	m := f.publishMedia(t.Context(), t)
	in := domain.MediaInput{Mode: "text2video", Params: map[string]any{"resolution": "720p"}}
	video := operation.GenerationResult{Outcome: operation.ProviderOutcomeCompleted, State: operation.ProviderTaskSucceeded}
	for _, raw := range []string{
		`{"total_tokens":108000}`, `{"completion_tokens":0}`, `{"completion_tokens":-1}`,
		`{"completion_tokens":1.5}`, `{"completion_tokens":108000,"total_tokens":107999}`,
	} {
		video.Usage = json.RawMessage(raw)
		got, err := application.MeterArkMedia(m, in, video)
		require.ErrorIs(t, err, domain.ErrUnknown, raw)
		require.Zero(t, got)
	}
	video.Usage = json.RawMessage(`{"completion_tokens":100000,"total_tokens":108000}`)
	got, err := application.MeterArkMedia(m, in, video)
	require.NoError(t, err)
	require.Equal(t, in.VideoUsage(100000), got)
}

func TestReleasedSeedreamActualPixelsAndReferenceFees(t *testing.T) {
	for _, tc := range []struct {
		upstream string
		refs     int
		pixels   []int64
		micros   int64
	}{
		{seedreamPro, 3, []int64{2610000}, 340000},
		{seedreamPro, 3, []int64{2610001}, 640000},
		{seedream55, 1, []int64{2610000, 2610001}, 410000},
	} {
		f := mediaReviews(t, tc.upstream)
		m := f.publishMedia(t.Context(), t)
		u := domain.Usage{ReferenceImages: int64(tc.refs)}
		copy(u.ImagePixels[:], tc.pixels)
		in := domain.MediaInput{Model: m.Name, Mode: "image2image", References: make([]domain.Reference, tc.refs), OutputCount: len(tc.pixels)}
		if tc.upstream == seedream55 {
			// A 5.5 decomposition may have multiple billable artifacts.
			// Its regular image generation mode permits only one output.
			_, err := m.MediaUnits(in, u)
			require.ErrorIs(t, err, domain.ErrUnknown)
			in.Mode, in.OutputCount, in.Params = "image_layers", 1, map[string]any{"max_layers": float64(len(tc.pixels))}
			u.ImageLayers = true
		}
		units, err := m.MediaUnits(in, u)
		require.NoError(t, err)
		require.Equal(t, tc.micros, mustPrice(t, m.Price, u))
		require.EqualValues(t, int64(tc.refs)-m.Price.MediaTariff.Image.FreeReferenceImages, units["image.reference"])
		u.ImagePixels[len(tc.pixels)] = 1
		_, err = m.MediaUnits(in, u)
		require.ErrorIs(t, err, domain.ErrUnknown)
	}
}

func mustPrice(t *testing.T, p domain.Price, u domain.Usage) int64 {
	t.Helper()
	n, err := p.Cost(u)
	require.NoError(t, err)
	return n
}

func TestReleasedMediaReceiptRejectsContradictoryCounters(t *testing.T) {
	f := mediaReviews(t, seedreamPro)
	m := f.publishMedia(t.Context(), t)
	in := domain.MediaInput{Model: m.Name, Mode: "text2image", OutputCount: 1}
	image := operation.GenerationResult{Outcome: operation.ProviderOutcomeCompleted, State: operation.ProviderTaskSucceeded,
		Images: []operation.GeneratedImage{{Bytes: pngBytes(t), MediaType: "image/png"}}}
	for _, raw := range []string{`{}`, `{"generated_images":2}`, `{"generated_images":1,"input_images":3}`} {
		image.Usage = json.RawMessage(raw)
		_, err := application.MeterArkMedia(m, in, image)
		require.ErrorIs(t, err, domain.ErrUnknown)
	}
	call, err := application.PreviewMedia(m, uuid.New(), json.RawMessage(`{"model":"`+m.Name+`","mode":"text2image","capability":"image.generate","params":{"size":"1K"},"output_count":1}`))
	require.NoError(t, err)
	call.MediaEstimate = &domain.MediaCreditEstimate{Kind: "estimate", Credits: 3, Variable: true}
	authorized, err := call.AuthorizedCredits()
	require.NoError(t, err)
	require.EqualValues(t, 3, authorized)
}
