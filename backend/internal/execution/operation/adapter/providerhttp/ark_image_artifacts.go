package providerhttp

import (
	"encoding/json"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

func arkSupportsImageGroup(model string) bool {
	return model == "doubao-seedream-4-0-250828"
}

func arkLayerLimit(input application.GenerationRequest) int {
	switch input.ModelID {
	case "doubao-seedream-5-5-261028":
		count, ok := integerParam(input.Params["max_layers"])
		if ok && count >= 2 && count <= 32 {
			return int(count)
		}
	case "doubao-seedream-5-0-pro-260628", "doubao-seedream-5-0-flash-260915":
		return 17
	}
	return 0
}

func applyArkLayerOptions(input application.GenerationRequest, payload map[string]any) bool {
	limit := arkLayerLimit(input)
	if limit == 0 || len(input.References) != 1 || input.OutputCount != 1 {
		return false
	}
	if size, present := input.Params["layer_size"]; present {
		payload["size"] = size
	}
	delete(payload, "max_layers")
	delete(payload, "layer_size")
	delete(payload, "text_recognition")
	payload["response_format"] = "url"
	payload["layer_decomposition"] = true
	if input.ModelID == "doubao-seedream-5-5-261028" {
		recognition, _ := input.Params["text_recognition"].(bool)
		payload["layer_decomposition_options"] = map[string]any{"max_images": limit, "text_recognition": recognition}
	}
	if input.Prompt == "" {
		delete(payload, "prompt")
	}
	return true
}

type arkImageArtifactMetadata struct {
	Size            string          `json:"size"`
	Index           *int            `json:"z_index,omitempty"`
	BoundingBox     json.RawMessage `json:"bounding_box,omitempty"`
	Name            string          `json:"name,omitempty"`
	Description     string          `json:"description,omitempty"`
	TextRecognition json.RawMessage `json:"text_recognition,omitempty"`
}

func parseArkImageArtifacts(input application.GenerationRequest, data []byte) (application.GenerationResult, bool) {
	var reply struct {
		Model string `json:"model"`
		Data  []struct {
			URL   string                 `json:"url"`
			Error *struct{ Code string } `json:"error"`
			arkImageArtifactMetadata
		} `json:"data"`
		Usage json.RawMessage `json:"usage"`
	}
	limit := input.OutputCount
	if input.Mode == "image_layers" {
		limit = arkLayerLimit(input)
	}
	if json.Unmarshal(data, &reply) != nil || reply.Model != input.ModelID || len(reply.Data) > limit {
		return unknownResult(), false
	}
	result := application.GenerationResult{Outcome: application.ProviderOutcomeCompleted,
		State: application.ProviderTaskSucceeded, Usage: safeUsage(reply.Usage)}
	for _, item := range reply.Data {
		if item.Error != nil && item.Error.Code != "" {
			if input.Mode == "image_layers" || item.URL != "" {
				return unknownResult(), false
			}
			continue
		}
		if _, valid := catalog.ImagePixels(item.Size); !valid || !validArkMediaOutput(item.URL) {
			return unknownResult(), false
		}
		meta, _ := json.Marshal(item.arkImageArtifactMetadata)
		result.Artifacts = append(result.Artifacts, application.GeneratedArtifact{Kind: "image", URL: item.URL, Metadata: meta})
	}
	return result, len(result.Artifacts) > 0
}
