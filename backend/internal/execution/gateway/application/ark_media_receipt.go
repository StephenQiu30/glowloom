package application

import (
	"bytes"
	"encoding/json"
	"image"
	_ "image/jpeg" // Register JPEG dimension decoding.
	_ "image/png"  // Register PNG dimension decoding.

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

// MeterArkMedia reads billable quantities from the original sanitized
// receipt. The same parser runs at the provider and persistence boundaries.
// A quote, image size preset or predicted token count cannot fill a gap.
func MeterArkMedia(model domain.Model, in domain.MediaInput, result operation.GenerationResult) (domain.Usage, error) {
	if model.VideoMetering != nil {
		var usage struct {
			CompletionTokens int64  `json:"completion_tokens"`
			TotalTokens      *int64 `json:"total_tokens"`
		}
		if json.Unmarshal(result.Usage, &usage) != nil || usage.CompletionTokens <= 0 ||
			usage.TotalTokens != nil && *usage.TotalTokens < usage.CompletionTokens {
			return domain.Usage{}, domain.ErrUnknown
		}
		measured := in.VideoUsage(usage.CompletionTokens)
		if !measured.IsVideoUsage() {
			return domain.Usage{}, domain.ErrUnknown
		}
		return measured, nil
	}
	tariff := model.Price.MediaTariff
	if tariff == nil || tariff.Meter != domain.ArkImagePixels || tariff.Image == nil ||
		result.State != operation.ProviderTaskSucceeded || result.Outcome != operation.ProviderOutcomeCompleted ||
		len(result.Audio) > 0 {
		return domain.Usage{}, domain.ErrUnknown
	}
	return arkImageUsage(result, in, *tariff.Image, model.Release != nil)
}

func arkImageUsage(result operation.GenerationResult, in domain.MediaInput, tariff domain.ImagePixelTariff, reviewed bool) (domain.Usage, error) {
	usage := domain.Usage{ImageLayers: in.Mode == "image_layers", ReferenceImages: int64(len(in.References))}
	var measured struct {
		GeneratedImages int    `json:"generated_images"`
		InputImages     *int64 `json:"input_images"`
	}
	measuredOK := json.Unmarshal(result.Usage, &measured) == nil && (measured.InputImages == nil || *measured.InputImages == usage.ReferenceImages)
	if len(result.Images) == 1 && !usage.ImageLayers && in.OutputCount == 1 {
		if reviewed && (!measuredOK || measured.GeneratedImages != 1 || len(result.Artifacts) > 0 || len(result.URLs) > 0) {
			return domain.Usage{}, domain.ErrUnknown
		}
		cfg, _, err := image.DecodeConfig(bytes.NewReader(result.Images[0].Bytes))
		if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 32768 || cfg.Height > 32768 {
			return domain.Usage{}, domain.ErrUnknown
		}
		usage.ImagePixels[0] = int64(cfg.Width) * int64(cfg.Height)
		return usage, nil
	}
	if !measuredOK || measured.GeneratedImages != len(result.Artifacts) || measured.GeneratedImages < 1 ||
		measured.GeneratedImages > in.ImageLayerCount(tariff) || measured.GeneratedImages > len(usage.ImagePixels) ||
		len(result.Images) > 0 || len(result.URLs) > 0 {
		return domain.Usage{}, domain.ErrUnknown
	}
	for i, item := range result.Artifacts {
		var metadata struct {
			Size string `json:"size"`
		}
		if item.Kind != "image" || json.Unmarshal(item.Metadata, &metadata) != nil {
			return domain.Usage{}, domain.ErrUnknown
		}
		pixels, ok := catalog.ImagePixels(metadata.Size)
		if !ok {
			return domain.Usage{}, domain.ErrUnknown
		}
		usage.ImagePixels[i] = pixels
	}
	return usage, nil
}
