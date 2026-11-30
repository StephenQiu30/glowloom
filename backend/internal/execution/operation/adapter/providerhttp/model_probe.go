package providerhttp

import (
	"context"

	catalogapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	catalogdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

// ProbeModel sends exactly one bounded real request. Callers must durably claim
// dispatch before calling, and must never retry an unknown result automatically.
func (c *Client) ProbeModel(ctx context.Context, config catalogdomain.ProviderConfig, model, capability, key string) catalogapp.ModelProbeResult {
	input := application.GenerationRequest{
		Config:      config,
		ModelID:     model,
		Capability:  capability,
		OutputCount: 1,
		Prompt:      "Reply with OK only.",
		Mode:        "text_to_text",
		Params:      map[string]any{"max_tokens": 4096},
	}
	switch capability {
	case "audio.generate":
		input.Mode, input.Prompt = "text2audio", "你好。"
		input.Params = map[string]any{"speaker": "zh_female_vv_uranus_bigtts"}
	case "image.generate":
		input.Mode, input.Prompt = "text2image", "A small blue circle on a white background."
		input.Params = map[string]any{}
	case "video.generate":
		input.Mode, input.Prompt = "text2video", "A blue circle slowly moving on a white background."
		input.Params = map[string]any{"duration": 4, "resolution": "720p"}
	}
	if driver, ok := c.drivers[config.AdapterKey]; ok {
		if defaults := driver.ProbeModelDefaultParams(capability); defaults != nil {
			for k, v := range defaults {
				input.Params[k] = v
			}
		}
	}
	generated, err := c.Submit(ctx, input, key)
	if err != nil {
		return catalogapp.ModelProbeResult{Result: "unknown", ErrorCode: "unreachable"}
	}
	switch generated.Outcome {
	case application.ProviderOutcomeCompleted:
		return catalogapp.ModelProbeResult{Result: "completed"}
	case application.ProviderOutcomeAccepted:
		return catalogapp.ModelProbeResult{Result: "accepted", TaskID: generated.TaskID}
	case application.ProviderOutcomeRejected, application.ProviderOutcomeNotSubmitted:
		return catalogapp.ModelProbeResult{Result: "rejected", ErrorCode: generated.ErrorCode}
	default:
		// This is the onboarding diagnostic only. A recognized rejection of
		// the probe does not change the generation driver's unknown cost.
		switch generated.ErrorCode {
		case "auth_failed", "permission_denied", "payment_required", "request_limited", "rate_limited", "insufficient_balance", "insufficient_quota", "invalid_parameters", "not_found", "ip_restricted", "region_restricted", "project_limit_exceeded", "organization_limit_exceeded", "content_rejected":
			return catalogapp.ModelProbeResult{Result: "rejected", ErrorCode: generated.ErrorCode}
		}
		return catalogapp.ModelProbeResult{Result: "unknown", ErrorCode: "unreachable"}
	}
}

// ProbeModelTask reads evidence for a previously accepted task using its original key.
func (c *Client) ProbeModelTask(ctx context.Context, config catalogdomain.ProviderConfig, taskID, key string) catalogapp.ModelProbeResult {
	result := catalogapp.ModelProbeResult{Result: "unknown", TaskID: taskID}
	generation, err := c.Query(ctx, config, taskID, key)
	if err != nil {
		return result
	}
	switch generation.State {
	case application.ProviderTaskSucceeded:
		result.Result = "completed"
	case application.ProviderTaskQueued, application.ProviderTaskRunning:
		result.Result = "accepted"
	case application.ProviderTaskFailed, application.ProviderTaskCancelled, application.ProviderTaskExpired:
		result.Result = "rejected"
		result.ErrorCode = "upstream_unavailable"
	}
	return result
}
