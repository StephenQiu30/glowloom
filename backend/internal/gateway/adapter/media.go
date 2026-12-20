package adapter

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// MediaAdapter executes unified image, video, and audio submit/poll operations
// directly in Go with proper timeouts (12m Ark audio), Vercel v4 headers,
// BytePlus GET polling, and Volcengine Music AK/SK SigV4 signing.
type MediaAdapter struct {
	Client *FencedClient
}

// NewMediaAdapter creates a unified full-modality MediaAdapter.
func NewMediaAdapter(client *FencedClient) *MediaAdapter {
	if client == nil {
		client = NewFencedClient(false)
	}
	return &MediaAdapter{Client: client}
}

// Dispatch executes one media submit or async task poll against target.
func (a *MediaAdapter) Dispatch(ctx context.Context, target model.ResolvedTarget, req model.MediaRequest) (model.MediaResponse, error) {
	timeout := defaultMediaTimeout(target.Route.Protocol)
	if req.TimeoutOverride > 0 {
		timeout = req.TimeoutOverride
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	method, endpoint, body, extraHeaders, err := a.buildMediaHTTPRequest(target, req)
	if err != nil {
		return model.MediaResponse{}, &UpstreamError{DefinitelyPreSend: true, FailureCode: "invalid_media_request", Cause: err}
	}

	var bodyReader io.Reader
	if len(body) > 0 {
		bodyReader = bytes.NewReader(body)
	}
	httpReq, err := http.NewRequestWithContext(ctx, method, endpoint, bodyReader)
	if err != nil {
		return model.MediaResponse{}, &UpstreamError{DefinitelyPreSend: true, FailureCode: "invalid_media_request", Cause: err}
	}
	if len(body) > 0 {
		httpReq.Header.Set("Content-Type", "application/json")
	}
	httpReq.Header.Set("Accept", "application/json")
	applyHeaders(httpReq, target.Headers)
	for k, v := range extraHeaders {
		httpReq.Header.Set(k, v)
	}

	resp, err := a.Client.Do(httpReq, target.AllowPrivate)
	if err != nil {
		return model.MediaResponse{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return model.MediaResponse{}, &UpstreamError{DefinitelyPreSend: false, FailureCode: "media_read_failed", Cause: err}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return model.MediaResponse{}, ClassifyHTTPStatus(resp, string(raw))
	}

	out := model.MediaResponse{
		HTTPStatus:        resp.StatusCode,
		RawBytes:          raw,
		ContentType:       resp.Header.Get("Content-Type"),
		ProviderRequestID: resp.Header.Get("x-request-id"),
	}
	if json.Valid(raw) {
		out.Body = json.RawMessage(raw)
		var probe struct {
			ID     string `json:"id"`
			TaskID string `json:"task_id"`
			Status string `json:"status"`
			Data   *struct {
				TaskID string `json:"task_id"`
				Status string `json:"status"`
			} `json:"data"`
		}
		if json.Unmarshal(raw, &probe) == nil {
			out.TaskID = firstNonEmpty(probe.TaskID, probe.ID)
			if out.TaskID == "" && probe.Data != nil {
				out.TaskID = probe.Data.TaskID
			}
			st := strings.ToLower(firstNonEmpty(probe.Status, func() string {
				if probe.Data != nil {
					return probe.Data.Status
				}
				return ""
			}()))
			out.Pending = st == "queued" || st == "pending" || st == "running" || st == "in_progress" || st == "processing" || st == "in_queue"
		}
	}
	return out, nil
}

func (a *MediaAdapter) buildMediaHTTPRequest(target model.ResolvedTarget, req model.MediaRequest) (string, string, []byte, map[string]string, error) {
	base := strings.TrimRight(target.BaseURL, "/")
	headers := map[string]string{}
	payload := injectModelIfObject(req.Payload, target.UpstreamModel)

	switch target.Route.Protocol {
	case model.ProtocolOpenAIImage, model.ProtocolArkImage, model.ProtocolBytePlusImage:
		headers["Authorization"] = "Bearer " + strings.TrimSpace(target.Secret.APIKey)
		return http.MethodPost, base + "/images/generations", payload, headers, nil

	case model.ProtocolOpenRouterImage:
		headers["Authorization"] = "Bearer " + strings.TrimSpace(target.Secret.APIKey)
		// OpenRouter image generation uses /chat/completions with modalities when messages are supplied,
		// or /images/generations for standard image payloads.
		if hasJSONField(payload, "messages") {
			return http.MethodPost, base + "/chat/completions", payload, headers, nil
		}
		return http.MethodPost, base + "/images/generations", payload, headers, nil

	case model.ProtocolVercelImage:
		// Always attach all 4 required Vercel AI Gateway v4 image headers.
		headers["Authorization"] = "Bearer " + strings.TrimSpace(target.Secret.APIKey)
		headers["ai-gateway-protocol-version"] = "0.0.1"
		headers["ai-gateway-auth-method"] = "api-key"
		headers["ai-image-model-specification-version"] = "2"
		headers["ai-model-id"] = target.UpstreamModel
		endpoint := strings.TrimSuffix(base, "/v1") + "/v4/ai/image-model"
		return http.MethodPost, endpoint, payload, headers, nil

	case model.ProtocolArkVideo, model.ProtocolBytePlusVideo:
		headers["Authorization"] = "Bearer " + strings.TrimSpace(target.Secret.APIKey)
		if req.TaskID != "" {
			// Proper GET polling for both Ark and BytePlus video tasks!
			return http.MethodGet, base + "/contents/generations/tasks/" + url.PathEscape(req.TaskID), nil, headers, nil
		}
		return http.MethodPost, base + "/contents/generations/tasks", payload, headers, nil

	case model.ProtocolOpenRouterVideo:
		headers["Authorization"] = "Bearer " + strings.TrimSpace(target.Secret.APIKey)
		if req.TaskID != "" {
			return http.MethodGet, base + "/videos/" + url.PathEscape(req.TaskID), nil, headers, nil
		}
		return http.MethodPost, base + "/videos", payload, headers, nil

	case model.ProtocolVolcengineAvatar:
		headers["Authorization"] = "Bearer " + strings.TrimSpace(target.Secret.APIKey)
		if req.TaskID != "" {
			return http.MethodPost, base + "/api/common/v3/get_result", payload, headers, nil
		}
		return http.MethodPost, base + "/api/common/v3/submit_task", payload, headers, nil

	case model.ProtocolVolcengineMotion:
		headers["Authorization"] = "Bearer " + strings.TrimSpace(target.Secret.APIKey)
		if req.TaskID != "" {
			return http.MethodPost, base + "/api/common/v3/get_result_v2", payload, headers, nil
		}
		return http.MethodPost, base + "/api/common/v3/submit_task_v2", payload, headers, nil

	case model.ProtocolVolcengineSpeech:
		headers["X-Api-Key"] = strings.TrimSpace(target.Secret.APIKey)
		if strings.Contains(strings.ToLower(target.UpstreamModel), "tts-2.0") {
			headers["Accept"] = "text/event-stream"
			return http.MethodPost, base + "/tts/unidirectional/sse", payload, headers, nil
		}
		return http.MethodPost, base + "/tts/create", payload, headers, nil

	case model.ProtocolArkAudio:
		headers["Authorization"] = "Bearer " + strings.TrimSpace(target.Secret.APIKey)
		return http.MethodPost, base + "/contents/generations", payload, headers, nil

	case model.ProtocolVolcengineMusic:
		action := "GenSongV5"
		if req.TaskID != "" {
			action = "QuerySong"
		}
		endpoint := fmt.Sprintf("%s/?Action=%s&Version=2024-08-12", base, action)
		sigHeaders, err := signVolcengineV4(http.MethodPost, endpoint, payload, target.Secret.AccessKeyID, target.Secret.SecretAccessKey, "imagination", "cn-beijing", time.Now().UTC())
		if err != nil {
			return "", "", nil, nil, err
		}
		return http.MethodPost, endpoint, payload, sigHeaders, nil

	default:
		return "", "", nil, nil, fmt.Errorf("%w: unsupported media protocol %q", model.ErrUnsupportedFeature, target.Route.Protocol)
	}
}

func defaultMediaTimeout(proto model.Protocol) time.Duration {
	if proto == model.ProtocolArkAudio {
		return 12 * time.Minute
	}
	return 3 * time.Minute
}

func injectModelIfObject(raw json.RawMessage, upstreamModel string) []byte {
	if len(raw) == 0 {
		return []byte("{}")
	}
	var obj map[string]any
	if json.Unmarshal(raw, &obj) != nil {
		return raw
	}
	if _, exists := obj["model"]; !exists && upstreamModel != "" {
		obj["model"] = upstreamModel
	}
	out, err := json.Marshal(obj)
	if err != nil {
		return raw
	}
	return out
}

func hasJSONField(raw []byte, key string) bool {
	var obj map[string]json.RawMessage
	if json.Unmarshal(raw, &obj) != nil {
		return false
	}
	_, ok := obj[key]
	return ok
}

// signVolcengineV4 computes Volcengine OpenAPI HMAC-SHA256 V4 signature headers for AK/SK providers.
func signVolcengineV4(method, rawURL string, body []byte, ak, sk, service, region string, now time.Time) (map[string]string, error) {
	if strings.TrimSpace(ak) == "" || strings.TrimSpace(sk) == "" {
		return nil, fmt.Errorf("%w: volcengine_music requires access_key_id and secret_access_key", model.ErrInvalid)
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, err
	}
	xDate := now.Format("20060102T150405Z")
	shortDate := now.Format("20060102")
	payloadHash := sha256Hex(body)
	canonicalHeaders := fmt.Sprintf("host:%s\nx-content-sha256:%s\nx-date:%s\n", u.Host, payloadHash, xDate)
	signedHeaders := "host;x-content-sha256;x-date"
	canonicalURI := u.Path
	if canonicalURI == "" {
		canonicalURI = "/"
	}
	canonicalReq := strings.Join([]string{method, canonicalURI, u.RawQuery, canonicalHeaders, signedHeaders, payloadHash}, "\n")
	scope := fmt.Sprintf("%s/%s/%s/request", shortDate, region, service)
	stringToSign := strings.Join([]string{"HMAC-SHA256", xDate, scope, sha256Hex([]byte(canonicalReq))}, "\n")

	kDate := hmacSHA256([]byte(sk), shortDate)
	kRegion := hmacSHA256(kDate, region)
	kService := hmacSHA256(kRegion, service)
	kSigning := hmacSHA256(kService, "request")
	signature := hex.EncodeToString(hmacSHA256(kSigning, stringToSign))

	return map[string]string{
		"X-Date":           xDate,
		"X-Content-Sha256": payloadHash,
		"Authorization":    fmt.Sprintf("HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s", ak, scope, signedHeaders, signature),
	}, nil
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func hmacSHA256(key []byte, msg string) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(msg))
	return mac.Sum(nil)
}
