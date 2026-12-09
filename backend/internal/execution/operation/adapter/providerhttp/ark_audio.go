package providerhttp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

func submitArkAudio(ctx context.Context, c *Client, input application.GenerationRequest, key string) (application.GenerationResult, error) {
	prompt := strings.TrimSpace(input.Prompt)
	roles := make([]string, 0, len(input.References))
	for _, ref := range input.References {
		roles = append(roles, ref.Role)
	}
	targetLanguage, _ := input.Params["target_language"].(string)
	if !validKey(key) || input.Config.AdapterKey != "volcengine_ark" || input.Config.Validate() != nil ||
		input.ModelID != catalog.VolcengineArkAudioModel || input.OutputCount != 1 ||
		utf8.RuneCountInString(prompt) > 10000 || !catalog.ValidArkAudioInput(input.Mode, prompt, targetLanguage, roles) ||
		(input.Mode != catalog.ArkAudioTranslate && prompt == "") {
		return invalidSubmissionResult(), nil
	}
	params := map[string]any{}
	if !applyAllowedParameters(input, params, false) {
		return invalidSubmissionResult(), nil
	}
	content := make([]map[string]any, 0, 1+len(input.References))
	if prompt != "" {
		if ms, ok := integerParam(params["target_duration_ms"]); ok && ms > 0 &&
			(input.Mode == catalog.ArkAudioText || input.Mode == catalog.ArkAudioReference) {
			prompt += fmt.Sprintf("\n目标音频时长约 %g 秒。", float64(ms)/1000)
		}
		content = append(content, map[string]any{"type": "text", "text": prompt})
	}
	for _, ref := range input.References {
		u, err := url.Parse(ref.URL)
		kind := ref.MediaKind
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" || len(ref.URL) > 8192 ||
			(ref.Role != "reference_"+kind && !(kind == "audio" && ref.Role == "separate_audio") && !(kind == "video" && ref.Role == "dubbing_video")) {
			return invalidSubmissionResult(), nil
		}
		switch kind {
		case "image", "audio", "video":
			content = append(content, map[string]any{"type": kind + "_url", kind + "_url": map[string]string{"url": ref.URL}, "role": ref.Role})
		default:
			return invalidSubmissionResult(), nil
		}
	}
	payload := map[string]any{"model": input.ModelID, "content": content, "output_format": "wav"}
	if format, ok := params["output_format"].(string); ok {
		if format != "wav" && format != "mp3" {
			return invalidSubmissionResult(), nil
		}
		payload["output_format"] = format
	}
	include := []string{}
	switch input.Mode {
	case catalog.ArkAudioTranslate:
		payload["dubbing_config"] = map[string]any{"target_language": params["target_language"]}
		include = append(include, "video_url")
	case catalog.ArkAudioVideo:
		include = append(include, "video_url")
	case catalog.ArkAudioText, catalog.ArkAudioReference:
		tuning := map[string]any{}
		for _, field := range []string{"speech_rate", "loudness_rate", "pitch_rate"} {
			if value, set := params[field]; set {
				tuning[field] = value
			}
		}
		if len(tuning) > 0 {
			payload["audio_config"] = tuning
		}
	}
	if requested, _ := params["include_subtitles"].(bool); requested && input.Mode != catalog.ArkAudioSeparate {
		include = append(include, "subtitles.srt")
		if input.Mode == catalog.ArkAudioTranslate {
			include = append(include, "subtitles_source.srt")
		}
	}
	if len(include) > 0 {
		payload["include"] = include
	}
	data, status, requestID, err := c.requestWithID(ctx, input.Config, key, http.MethodPost, "/contents/generations", payload, 1<<20)
	if err != nil {
		return submissionTransportFailure(err), nil
	}
	result := unknownResult()
	if status == http.StatusOK {
		result = arkAudioResult(input, data)
	} else {
		result.ErrorCode = arkSubmitError(status, data)
	}
	result.HTTPStatus, result.ProviderLogID = status, requestID
	return result, nil
}

type arkAudioSubtitle struct {
	URL    string `json:"url"`
	Format string `json:"format"`
}

func arkAudioResult(input application.GenerationRequest, data []byte) application.GenerationResult {
	var reply struct {
		ID      string `json:"id"`
		Model   string `json:"model"`
		Content struct {
			Audios []struct {
				URL         string `json:"url"`
				Type        string `json:"type"`
				Description string `json:"description"`
			} `json:"audios"`
			VideoURL        string             `json:"video_url"`
			Subtitles       []arkAudioSubtitle `json:"subtitles"`
			SourceSubtitles []arkAudioSubtitle `json:"subtitles_source"`
		} `json:"content"`
		Usage json.RawMessage `json:"usage"`
	}
	if json.Unmarshal(data, &reply) != nil || !validTaskID(reply.ID) || reply.Model != input.ModelID {
		return unknownResult()
	}
	maxTracks := 1
	if input.Mode == catalog.ArkAudioSeparate {
		maxTracks = catalog.ArkAudioMaxTracks
	}
	if len(reply.Content.Audios) == 0 || len(reply.Content.Audios) > maxTracks {
		return unknownResult()
	}
	result := application.GenerationResult{
		Outcome: application.ProviderOutcomeCompleted, State: application.ProviderTaskSucceeded,
		TaskID: reply.ID, Usage: safeUsage(reply.Usage),
	}
	for _, track := range reply.Content.Audios {
		if !validArkMediaOutput(track.URL) {
			return unknownResult()
		}
		var metadata json.RawMessage
		if input.Mode == catalog.ArkAudioSeparate {
			metadata, _ = json.Marshal(map[string]string{"track_type": track.Type, "description": track.Description})
		}
		result.Artifacts = append(result.Artifacts, application.GeneratedArtifact{Kind: "audio", URL: track.URL, Metadata: metadata})
	}
	if raw := reply.Content.VideoURL; raw != "" {
		if (input.Mode != catalog.ArkAudioVideo && input.Mode != catalog.ArkAudioTranslate) || !validArkMediaOutput(raw) {
			return unknownResult()
		}
		result.Artifacts = append(result.Artifacts, application.GeneratedArtifact{Kind: "video", URL: raw})
	}
	for _, subtitles := range []struct {
		role  string
		items []arkAudioSubtitle
	}{
		{"generated", reply.Content.Subtitles},
		{"source", reply.Content.SourceSubtitles},
	} {
		if len(subtitles.items) > 1 || subtitles.role == "source" && input.Mode != catalog.ArkAudioTranslate && len(subtitles.items) != 0 {
			return unknownResult()
		}
		for _, caption := range subtitles.items {
			if caption.Format != "srt" || !validArkMediaOutput(caption.URL) {
				return unknownResult()
			}
			metadata, _ := json.Marshal(map[string]string{"format": "srt", "subtitle_role": subtitles.role})
			result.Artifacts = append(result.Artifacts, application.GeneratedArtifact{Kind: "document", URL: caption.URL, Metadata: metadata})
		}
	}
	return result
}

func validArkMediaOutput(raw string) bool {
	parsed, err := url.Parse(raw)
	return err == nil && parsed.Scheme == "https" && parsed.User == nil && parsed.Port() == "" &&
		parsed.Fragment == "" && strings.HasSuffix(parsed.Hostname(), ".tos-cn-beijing.volces.com")
}
