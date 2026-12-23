package providerhttp

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"

	catalogapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	catalogdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

// VolcengineArkDriver implements the communication strategy for Volcengine Ark (方舟)
// and BytePlus MaaS APIs (chat completions, image generations, and video tasks).
type VolcengineArkDriver struct{}

func init() {
	RegisterDriver(&VolcengineArkDriver{}, "volcengine_ark", "byteplus")
}

// Submit sends generation input using this adapter's provider protocol.
func (d *VolcengineArkDriver) Submit(ctx context.Context, c *Client, input application.GenerationRequest, key string) (application.GenerationResult, error) {
	if input.Capability == "audio.generate" {
		return submitArkAudio(ctx, c, input, key)
	}
	checked := input
	if checked.Capability == "image.generate" && checked.Config.AdapterKey == "volcengine_ark" {
		checked.OutputCount = 1
		if input.Mode == "image_layers" && input.Prompt == "" {
			checked.Prompt = "layers"
		}
	}
	if !validKey(key) || !validateCommonInput(checked) {
		return invalidSubmissionResult(), nil
	}
	payload := map[string]any{"model": input.ModelID, "prompt": input.Prompt}
	path := ""

	var (
		frames          []map[string]any
		references      []map[string]any
		referenceVideos int
		seenFrames      = map[string]bool{}
	)

	switch input.Capability {
	case "text.generate":
		if input.OutputCount != 1 || len(input.References) != 0 || input.Mode != "text_to_text" {
			return invalidSubmissionResult(), nil
		}
		path = "/chat/completions"
		delete(payload, "prompt")
		payload["messages"] = []map[string]string{{"role": "user", "content": input.Prompt}}
		payload["stream"] = false

	case "image.generate":
		if input.OutputCount < 1 || input.OutputCount > 15 ||
			input.Config.AdapterKey != "volcengine_ark" && (input.OutputCount != 1 || input.Mode == "image_layers") {
			return invalidSubmissionResult(), nil
		}
		path = "/images/generations"
		payload["response_format"] = "b64_json"
		// Single-image and non-streaming are the API defaults. Sending these
		// optional controls is rejected by Seedream 5.0 Pro and Flash.
		if len(input.References) > 0 {
			images := make([]string, 0, len(input.References))
			for _, ref := range input.References {
				if len(ref.ImageBytes) != 0 {
					kind := http.DetectContentType(ref.ImageBytes)
					if ref.MediaKind != "image" || len(ref.ImageBytes) > 30<<20 || (kind != "image/png" && kind != "image/jpeg" && kind != "image/webp" && kind != "image/gif" && kind != "image/bmp") {
						return invalidSubmissionResult(), nil
					}
					images = append(images, "data:"+kind+";base64,"+base64.StdEncoding.EncodeToString(ref.ImageBytes))
					continue
				}
				parsed, err := url.Parse(ref.URL)
				if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil || len(ref.URL) > 8192 {
					return invalidSubmissionResult(), nil
				}
				images = append(images, ref.URL)
			}
			payload["image"] = images
		}
		if input.OutputCount > 1 {
			if len(input.References)+input.OutputCount > 15 || !catalogdomain.IsArkImageGroupModel(input.ModelID) {
				return invalidSubmissionResult(), nil
			}
			payload["response_format"] = "url"
			payload["sequential_image_generation"] = "auto"
			payload["sequential_image_generation_options"] = map[string]int{"max_images": input.OutputCount}
		}

	case "video.generate":
		if input.OutputCount != 1 {
			return invalidSubmissionResult(), nil
		}
		path = "/contents/generations/tasks"
		arkContent := []map[string]any{{"type": "text", "text": input.Prompt}}
		for _, ref := range input.References {
			parsed, err := url.Parse(ref.URL)
			if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil || len(ref.URL) > 8192 {
				return invalidSubmissionResult(), nil
			}
			if ref.MediaKind != "" && ref.MediaKind != "image" {
				kind := ref.MediaKind
				if (input.Mode != "omni_reference" && input.Mode != "video_edit" && input.Mode != "video_extend") || (kind != "video" && kind != "audio") ||
					(ref.Role != "subject" && ref.Role != "reference" && ref.Role != "reference_"+kind) {
					return invalidSubmissionResult(), nil
				}
				if kind == "video" {
					referenceVideos++
				}
				item := map[string]any{"type": kind + "_url", kind + "_url": map[string]string{"url": ref.URL}, "role": "reference_" + kind}
				references = append(references, item)
				arkContent = append(arkContent, item)
				continue
			}
			item := map[string]any{"type": "image_url", "image_url": map[string]string{"url": ref.URL}}
			switch ref.Role {
			case "first_frame", "last_frame":
				if seenFrames[ref.Role] {
					return invalidSubmissionResult(), nil
				}
				seenFrames[ref.Role] = true
				item["role"] = ref.Role
				frames = append(frames, item)
			case "reference_image", "reference", "subject":
				item["role"] = "reference_image"
				references = append(references, item)
			default:
				return invalidSubmissionResult(), nil
			}
			arkContent = append(arkContent, item)
		}
		if len(frames) > 0 && len(references) > 0 || seenFrames["last_frame"] && !seenFrames["first_frame"] {
			return invalidSubmissionResult(), nil
		}
		delete(payload, "prompt")
		payload["content"] = arkContent

	default:
		return invalidSubmissionResult(), nil
	}

	if !applyAllowedParameters(input, payload, input.Capability == "video.generate") {
		return invalidSubmissionResult(), nil
	}
	if input.Mode == "image_layers" {
		if !applyArkLayerOptions(input, payload) {
			return invalidSubmissionResult(), nil
		}
	} else if _, present := input.Params["max_layers"]; present {
		delete(payload, "max_layers")
	}
	if value, present := input.Params["thinking"]; present {
		mode, ok := value.(string)
		if input.Config.AdapterKey != "volcengine_ark" || input.Capability != "text.generate" || !ok || mode != "disabled" {
			return invalidSubmissionResult(), nil
		}
		payload["thinking"] = map[string]string{"type": mode}
	}
	seedance25 := input.Config.AdapterKey == "volcengine_ark" && catalogdomain.UsesAdaptiveSeedanceGeometry(input.ModelID)
	if seedance25 && input.Capability == "video.generate" {
		switch input.Mode {
		case "image2video":
			payload["ratio"] = "adaptive"
		case "omni_reference":
			payload["omni_reference_task_type"] = "reference"
		case "video_edit":
			payload["omni_reference_task_type"] = "edit"
			payload["ratio"] = "adaptive"
			payload["duration"] = -1
		case "video_extend":
			payload["omni_reference_task_type"] = "extend"
			payload["ratio"] = "adaptive"
		}
	}

	validMode := false
	switch input.Capability {
	case "text.generate":
		validMode = input.Mode == "text_to_text"
	case "image.generate":
		validMode = input.Mode == "text2image" && len(input.References) == 0 || input.Mode == "image2image" && len(input.References) > 0 || input.Mode == "image_layers" && len(input.References) == 1
	case "video.generate":
		validMode = input.Mode == "text2video" && len(input.References) == 0 || input.Mode == "image2video" && seenFrames["first_frame"] || input.Mode == "omni_reference" && len(references) > 0 ||
			seedance25 && (input.Mode == "video_edit" || input.Mode == "video_extend") && referenceVideos == 1
	}
	if !validMode {
		return invalidSubmissionResult(), nil
	}

	data, status, requestID, err := c.requestWithID(ctx, input.Config, key, http.MethodPost, path, payload, 64<<20)
	if err != nil {
		result := submissionTransportFailure(err)
		result.HTTPStatus, result.ProviderLogID = status, requestID
		return result, nil
	}
	if status < 200 || status >= 300 {
		return application.GenerationResult{Outcome: application.ProviderOutcomeUnknown, HTTPStatus: status, ProviderLogID: requestID, ErrorCode: arkSubmitError(status, data)}, nil
	}
	result, ok := parseStandardGenerationResponse(input, data)
	if input.Mode == "image_layers" || input.Capability == "image.generate" && input.OutputCount > 1 {
		result, ok = parseArkImageArtifacts(input, data)
	}
	if !ok {
		result = unknownResult()
	}
	result.HTTPStatus, result.ProviderLogID = status, requestID
	return result, nil
}

// Query reads provider progress or reports that polling is unsupported.
func (d *VolcengineArkDriver) Query(ctx context.Context, c *Client, config catalogdomain.ProviderConfig, taskID, key string) (result application.GenerationResult, resultErr error) {
	if config.Validate() != nil || !validKey(key) || !validTaskID(taskID) {
		return unknownResult(), nil
	}
	path := "/contents/generations/tasks/" + taskID
	data, status, requestID, err := c.requestWithID(ctx, config, key, http.MethodGet, path, nil, 1<<20)
	defer func() { result.HTTPStatus, result.ProviderLogID = status, requestID }()
	if err != nil {
		return application.GenerationResult{State: application.ProviderTaskUnknown, ErrorCode: "query_unreachable"}, nil
	}
	if status < 200 || status >= 300 {
		state := "unknown"
		if status == 404 {
			state = "not_found"
		}
		return application.GenerationResult{State: application.ProviderTaskState(state), ErrorCode: safeHTTPErrorBody(status, data)}, nil
	}
	var response struct {
		ID      string `json:"id"`
		Status  string `json:"status"`
		Content struct {
			VideoURL string `json:"video_url"`
		} `json:"content"`
		Usage json.RawMessage `json:"usage"`
	}
	if json.Unmarshal(data, &response) != nil || response.ID != taskID {
		return unknownResult(), nil
	}
	result = application.GenerationResult{TaskID: taskID, Usage: safeUsage(response.Usage)}
	switch response.Status {
	case "queued", "pending":
		result.State = application.ProviderTaskPending
	case "running", "in_progress":
		result.State = application.ProviderTaskRunning
	case "failed", "expired":
		result.State = application.ProviderTaskFailed
		result.ErrorCode = "generation_failed"
	case "cancelled":
		result.State = application.ProviderTaskCancelled
	case "completed", "succeeded":
		result.State = application.ProviderTaskSucceeded
		parsed, err := url.Parse(response.Content.VideoURL)
		if err != nil || parsed.Scheme != "https" || parsed.User != nil || parsed.Port() != "" || !strings.HasSuffix(parsed.Hostname(), ".tos-cn-beijing.volces.com") {
			return unknownResult(), nil
		}
		result.URLs = []string{response.Content.VideoURL}
	default:
		return unknownResult(), nil
	}
	return result, nil
}

// Probe performs the configured provider credential check.
func (d *VolcengineArkDriver) Probe(ctx context.Context, c *Client, config catalogdomain.ProviderConfig, key string) catalogapp.ProbeResult {
	result := catalogapp.ProbeResult{Auth: "unknown", Adapter: "ok", Discovery: "unsupported", Candidates: []catalogapp.ModelCandidate{}}
	if config.Validate() != nil || !validKey(key) {
		result.Adapter = "unsupported"
		return result
	}
	data, status, err := c.request(ctx, config, key, http.MethodGet, "/contents/generations/tasks?page_size=1", nil, 1<<20)
	if err != nil {
		result.Auth = "unreachable"
		return result
	}
	result.HTTPStatus = status
	if status != 200 {
		result.Auth = safeHTTPErrorBody(status, data)
		return result
	}
	var response struct {
		Items []json.RawMessage `json:"items"`
	}
	if json.Unmarshal(data, &response) != nil || response.Items == nil {
		result.Auth = "invalid_response"
		return result
	}
	result.Auth = "ok"
	return result
}

// ProbeModelDefaultParams applies this adapter's model-probe parameter defaults.
func (d *VolcengineArkDriver) ProbeModelDefaultParams(capability string) map[string]any {
	if capability == "image.generate" {
		return map[string]any{"size": "2K"}
	}
	return nil
}
