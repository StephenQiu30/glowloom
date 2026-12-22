package catalog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/adapter"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// DiscoveryRequest carries connection parameters for transaction-free model discovery.
type DiscoveryRequest struct {
	PresetID     string                 `json:"preset_id"`
	APIFormat    model.APIFormat        `json:"api_format"`
	BaseURL      string                 `json:"base_url"`
	Secret       model.CredentialSecret `json:"-"`
	Headers      map[string]string      `json:"headers,omitempty"`
	AllowPrivate bool                   `json:"allow_private_network,omitempty"`
}

// DiscoveryResponse returns verified connectivity status and all selectable models.
type DiscoveryResponse struct {
	Verified             bool                 `json:"verified"`
	Source               string               `json:"source"` // live | curated_fallback | auth_only
	Warning              string               `json:"warning,omitempty"`
	SupportsManualModels bool                 `json:"supports_manual_models"`
	Models               []model.CatalogModel `json:"models"`
}

// Discoverer probes upstream model endpoints strictly outside any database transaction.
type Discoverer struct {
	Client *adapter.FencedClient
}

// NewDiscoverer constructs a transaction-free upstream model discoverer.
func NewDiscoverer(client *adapter.FencedClient) *Discoverer {
	if client == nil {
		client = adapter.NewFencedClient(false)
	}
	return &Discoverer{Client: client}
}

// FetchModels validates credentials and returns live + curated models for any official or custom provider.
func (d *Discoverer) FetchModels(ctx context.Context, req DiscoveryRequest) (DiscoveryResponse, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	preset, hasPreset := FindPreset(req.PresetID)
	format := req.APIFormat
	if format == "" && hasPreset {
		format = preset.APIFormat
	}
	if format == "" {
		format = model.APIFormatOpenAI
	}
	baseURL := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	if baseURL == "" && hasPreset {
		baseURL = strings.TrimRight(preset.DefaultBaseURL, "/")
	}
	if baseURL == "" {
		return DiscoveryResponse{}, fmt.Errorf("%w: base_url is required", model.ErrInvalid)
	}
	if _, err := adapter.ValidateTargetURL(baseURL, req.AllowPrivate || d.Client.AllowPrivateNetwork); err != nil {
		return DiscoveryResponse{}, err
	}
	if req.Secret.IsEmpty() {
		return DiscoveryResponse{}, fmt.Errorf("%w: api_key or ak/sk credential is required", model.ErrInvalid)
	}

	// Non-listing media providers return curated catalog after checking required credentials.
	switch format {
	case model.APIFormatVolcengineSpeech, model.APIFormatVolcengineMusic, model.APIFormatVolcengineAvatar, model.APIFormatVolcengineMotion:
		return DiscoveryResponse{
			Verified:             true,
			Source:               "curated_fallback",
			Warning:              "该服务商不提供在线模型列表接口，已展示内置常用模型，也可手动补充模型 ID",
			SupportsManualModels: true,
			Models:               cloneCurated(preset),
		}, nil
	}

	var (
		models []model.CatalogModel
		err    error
	)
	switch format {
	case model.APIFormatAnthropic:
		models, err = d.fetchAnthropicModels(ctx, baseURL, req)
	case model.APIFormatGemini:
		models, err = d.fetchGeminiModels(ctx, baseURL, req)
	default:
		if strings.EqualFold(req.PresetID, "openrouter") {
			models, err = d.fetchOpenAIModels(ctx, baseURL+"/models/user", req)
			if err != nil {
				models, err = d.fetchOpenAIModels(ctx, baseURL+"/models", req)
			}
		} else {
			models, err = d.fetchOpenAIModels(ctx, normalizeOpenAIModelsURL(baseURL), req)
		}
	}

	if err != nil {
		// Auth rejections (401/403) must fail fast so the operator fixes the API key immediately.
		var upErr *adapter.UpstreamError
		if isAuthError(err, &upErr) {
			return DiscoveryResponse{}, err
		}
		// If a known preset has curated models (e.g. BytePlus / Vercel where /models may be restricted),
		// gracefully return the curated catalog with a clear notice instead of dead-ending onboarding.
		if hasPreset && len(preset.CuratedModels) > 0 {
			return DiscoveryResponse{
				Verified:             false,
				Source:               "curated_fallback",
				Warning:              fmt.Sprintf("在线拉取目录失败（%s），已回退展示内置目录，仍可直接勾选或手动添加", err.Error()),
				SupportsManualModels: true,
				Models:               cloneCurated(preset),
			}, nil
		}
		return DiscoveryResponse{}, err
	}

	// Merge curated models that might not appear in /models (e.g., media models on Ark/Vercel/OpenAI)
	// while keeping live models first and deduplicated.
	merged := mergeLiveAndCurated(req.PresetID, format, models, preset.CuratedModels)
	return DiscoveryResponse{
		Verified:             true,
		Source:               "live",
		SupportsManualModels: true,
		Models:               merged,
	}, nil
}

func (d *Discoverer) fetchOpenAIModels(ctx context.Context, endpoint string, req DiscoveryRequest) ([]model.CatalogModel, error) {
	body, err := d.readOpenAIModels(ctx, endpoint, req)
	if err != nil {
		return nil, err
	}
	return parseOpenAICatalogPayload(req.PresetID, req.APIFormat, body)
}

// DirectModelList returns the authenticated response without enrichment,
// display-name aliases, cached models, manual entries or curated fallbacks.
func (d *Discoverer) DirectModelList(ctx context.Context, presetID, baseURL, apiKey string) ([]byte, error) {
	preset, ok := FindPreset(presetID)
	if !ok || (preset.APIFormat != model.APIFormatOpenAI && preset.APIFormat != model.APIFormatVolcengineArk) || baseURL == "" || baseURL != preset.DefaultBaseURL || apiKey == "" {
		return nil, model.ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return d.readOpenAIModels(ctx, normalizeOpenAIModelsURL(baseURL), DiscoveryRequest{Secret: model.CredentialSecret{APIKey: apiKey}})
}

func (d *Discoverer) readOpenAIModels(ctx context.Context, endpoint string, req DiscoveryRequest) ([]byte, error) {
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Authorization", "Bearer "+strings.TrimSpace(req.Secret.APIKey))
	httpReq.Header.Set("Accept", "application/json")
	applyExtraHeaders(httpReq, req.Headers)

	resp, err := d.Client.Do(httpReq, req.AllowPrivate)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	const maxList = 4 << 20
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxList+1))
	if len(body) > maxList {
		return nil, model.ErrInvalid
	}
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, adapter.ClassifyHTTPStatus(resp, string(body))
	}

	return body, nil
}

func (d *Discoverer) fetchAnthropicModels(ctx context.Context, baseURL string, req DiscoveryRequest) ([]model.CatalogModel, error) {
	endpoint := strings.TrimRight(baseURL, "/")
	if !strings.HasSuffix(endpoint, "/v1") {
		endpoint += "/v1"
	}
	endpoint += "/models?limit=1000"
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("x-api-key", strings.TrimSpace(req.Secret.APIKey))
	httpReq.Header.Set("anthropic-version", "2023-06-01")
	httpReq.Header.Set("Accept", "application/json")
	applyExtraHeaders(httpReq, req.Headers)

	resp, err := d.Client.Do(httpReq, req.AllowPrivate)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, adapter.ClassifyHTTPStatus(resp, string(body))
	}
	return parseOpenAICatalogPayload(req.PresetID, model.APIFormatAnthropic, body)
}

func (d *Discoverer) fetchGeminiModels(ctx context.Context, baseURL string, req DiscoveryRequest) ([]model.CatalogModel, error) {
	endpoint := strings.TrimRight(baseURL, "/")
	if !strings.Contains(endpoint, "/v1") {
		endpoint += "/v1beta"
	}
	endpoint += "/models?pageSize=200&key=" + url.QueryEscape(strings.TrimSpace(req.Secret.APIKey))
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Accept", "application/json")
	applyExtraHeaders(httpReq, req.Headers)

	resp, err := d.Client.Do(httpReq, req.AllowPrivate)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, adapter.ClassifyHTTPStatus(resp, string(body))
	}

	var payload struct {
		Models []struct {
			Name                       string   `json:"name"`
			DisplayName                string   `json:"displayName"`
			InputTokenLimit            int      `json:"inputTokenLimit"`
			OutputTokenLimit           int      `json:"outputTokenLimit"`
			SupportedGenerationMethods []string `json:"supportedGenerationMethods"`
		} `json:"models"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, fmt.Errorf("decode gemini models payload: %w", err)
	}
	out := make([]model.CatalogModel, 0, len(payload.Models))
	for _, m := range payload.Models {
		id := strings.TrimPrefix(strings.TrimSpace(m.Name), "models/")
		if id == "" {
			continue
		}
		capHint := ""
		for _, method := range m.SupportedGenerationMethods {
			if strings.EqualFold(method, "embedContent") {
				capHint = "embedding"
			}
		}
		item := model.CatalogModel{
			ID:                id,
			DisplayName:       strings.TrimSpace(m.DisplayName),
			Capability:        InferCapability(id, capHint),
			ContextWindow:     m.InputTokenLimit,
			MaxOutputTokens:   m.OutputTokenLimit,
			SupportsTools:     capHint == "",
			SupportsStreaming: capHint == "",
			Source:            "live",
		}
		out = append(out, EnrichCatalogModel(req.PresetID, model.APIFormatGemini, item))
	}
	return out, nil
}

func parseOpenAICatalogPayload(presetID string, format model.APIFormat, body []byte) ([]model.CatalogModel, error) {
	var envelope struct {
		Data   []rawCatalogItem `json:"data"`
		Models []rawCatalogItem `json:"models"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		return nil, fmt.Errorf("decode upstream /models JSON: %w", err)
	}
	items := envelope.Data
	if len(items) == 0 {
		items = envelope.Models
	}
	out := make([]model.CatalogModel, 0, len(items))
	seen := make(map[string]struct{}, len(items))
	for _, raw := range items {
		id := strings.TrimSpace(raw.ID)
		if id == "" {
			id = strings.TrimSpace(raw.Name)
		}
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		displayName := strings.TrimSpace(raw.DisplayName)
		if displayName == "" && raw.Name != "" && raw.Name != id {
			displayName = strings.TrimSpace(raw.Name)
		}
		modalities := raw.InputModalities
		if len(modalities) == 0 {
			modalities = raw.InputModalitiesCamel
		}
		if len(modalities) == 0 && raw.Architecture != nil {
			modalities = raw.Architecture.InputModalities
		}
		capHint := raw.ModelType
		if capHint == "" && raw.Architecture != nil {
			for _, om := range raw.Architecture.OutputModalities {
				if strings.EqualFold(om, "image") && !containsFold(raw.Architecture.OutputModalities, "text") {
					capHint = "image"
				}
			}
		}
		ctxWin := raw.ContextLength
		if ctxWin == 0 && raw.TopProvider != nil {
			ctxWin = raw.TopProvider.ContextLength
		}
		maxOut := raw.MaxCompletionTokens
		if maxOut == 0 && raw.TopProvider != nil {
			maxOut = raw.TopProvider.MaxCompletionTokens
		}
		var priceRef *model.PriceSpec
		if raw.Pricing != nil {
			inRate := parseFloatString(raw.Pricing.Prompt) * 1_000_000
			outRate := parseFloatString(raw.Pricing.Completion) * 1_000_000
			imgRate := parseFloatString(raw.Pricing.Image)
			if inRate > 0 || outRate > 0 || imgRate > 0 {
				priceRef = &model.PriceSpec{
					Currency:           "USD",
					InputPerMillion:    inRate,
					OutputPerMillion:   outRate,
					PerImage:           imgRate,
					ObservedFromSource: "upstream_catalog",
				}
			}
		}
		item := model.CatalogModel{
			ID:              id,
			DisplayName:     displayName,
			Capability:      InferCapability(id, capHint),
			ContextWindow:   ctxWin,
			MaxOutputTokens: maxOut,
			InputModalities: modalities,
			SupportsTools:   InferCapability(id, capHint) == model.CapabilityChat,
			Source:          "live",
			PriceReference:  priceRef,
		}
		out = append(out, EnrichCatalogModel(presetID, format, item))
	}
	return out, nil
}

type rawCatalogItem struct {
	ID                   string   `json:"id"`
	Name                 string   `json:"name"`
	DisplayName          string   `json:"display_name"`
	ModelType            string   `json:"model_type"`
	ContextLength        int      `json:"context_length"`
	MaxCompletionTokens  int      `json:"max_completion_tokens"`
	InputModalities      []string `json:"input_modalities"`
	InputModalitiesCamel []string `json:"inputModalities"`
	Architecture         *struct {
		InputModalities  []string `json:"input_modalities"`
		OutputModalities []string `json:"output_modalities"`
	} `json:"architecture"`
	TopProvider *struct {
		ContextLength       int `json:"context_length"`
		MaxCompletionTokens int `json:"max_completion_tokens"`
	} `json:"top_provider"`
	Pricing *struct {
		Prompt     any `json:"prompt"`
		Completion any `json:"completion"`
		Image      any `json:"image"`
	} `json:"pricing"`
}

func normalizeOpenAIModelsURL(baseURL string) string {
	b := strings.TrimRight(baseURL, "/")
	if strings.HasSuffix(b, "/models") {
		return b
	}
	return b + "/models"
}

func applyExtraHeaders(req *http.Request, headers map[string]string) {
	for k, v := range headers {
		key := strings.TrimSpace(k)
		if key == "" || strings.EqualFold(key, "authorization") || strings.EqualFold(key, "host") {
			continue
		}
		req.Header.Set(key, strings.TrimSpace(v))
	}
}

func mergeLiveAndCurated(presetID string, format model.APIFormat, live, curated []model.CatalogModel) []model.CatalogModel {
	out := make([]model.CatalogModel, 0, len(live)+len(curated))
	seen := make(map[string]struct{}, len(live)+len(curated))
	for _, m := range live {
		seen[strings.ToLower(m.ID)] = struct{}{}
		out = append(out, m)
	}
	for _, c := range curated {
		if _, ok := seen[strings.ToLower(c.ID)]; ok {
			continue
		}
		out = append(out, EnrichCatalogModel(presetID, format, c))
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Source != out[j].Source {
			return out[i].Source == "live"
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func cloneCurated(preset model.ProviderPreset) []model.CatalogModel {
	out := make([]model.CatalogModel, 0, len(preset.CuratedModels))
	for _, m := range preset.CuratedModels {
		out = append(out, EnrichCatalogModel(preset.ID, preset.APIFormat, m))
	}
	return out
}

func isAuthError(err error, target **adapter.UpstreamError) bool {
	if err == nil {
		return false
	}
	var up *adapter.UpstreamError
	if errors.As(err, &up) {
		*target = up
		return up.StatusCode == http.StatusUnauthorized || up.StatusCode == http.StatusForbidden
	}
	return false
}

func containsFold(items []string, needle string) bool {
	for _, item := range items {
		if strings.EqualFold(item, needle) {
			return true
		}
	}
	return false
}

func parseFloatString(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case string:
		f, _ := strconv.ParseFloat(strings.TrimSpace(x), 64)
		return f
	default:
		return 0
	}
}
