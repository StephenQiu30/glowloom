package catalog

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/adapter"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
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
	Source               string               `json:"source"` // live | auth_only
	Warning              string               `json:"warning,omitempty"`
	SupportsManualModels bool                 `json:"supports_manual_models"`
	Models               []model.CatalogModel `json:"models"`
}

// Discoverer probes upstream model endpoints strictly outside any database transaction.
type Discoverer struct {
	reader  contract.GatewayReader
	fixture *adapter.FencedClient
}

// NewGatewayDiscoverer only uses the named gateway operation, even on outage.
func NewGatewayDiscoverer(reader contract.GatewayReader) *Discoverer {
	return &Discoverer{reader: reader}
}

// NewDiscoverer accepts an explicit, isolated protocol fixture transport.
func NewDiscoverer(client *adapter.FencedClient) *Discoverer {
	if client == nil || client.OverrideTransport == nil {
		return &Discoverer{}
	}
	return &Discoverer{fixture: client}
}

// FetchModels returns only models listed by the current connection.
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
	if _, err := adapter.ValidateTargetURL(baseURL, d.fixture != nil && (req.AllowPrivate || d.fixture.AllowPrivateNetwork)); err != nil {
		return DiscoveryResponse{}, err
	}
	if req.Secret.IsEmpty() {
		return DiscoveryResponse{}, fmt.Errorf("%w: api_key or ak/sk credential is required", model.ErrInvalid)
	}

	// A credential alone cannot prove model access.
	switch format {
	case model.APIFormatVolcengineSpeech, model.APIFormatVolcengineMusic, model.APIFormatVolcengineAvatar, model.APIFormatVolcengineMotion:
		return DiscoveryResponse{
			Source: "auth_only", Warning: "该供应商不支持获取目录，请手动添加模型 ID。", SupportsManualModels: true, Models: []model.CatalogModel{},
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
		} else {
			models, err = d.fetchOpenAIModels(ctx, normalizeOpenAIModelsURL(baseURL), req)
		}
	}

	if err != nil {
		return DiscoveryResponse{}, err
	}
	sort.SliceStable(models, func(i, j int) bool { return models[i].ID < models[j].ID })
	return DiscoveryResponse{
		Verified:             true,
		Source:               "live",
		SupportsManualModels: req.PresetID == "compatible",
		Models:               models,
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
	if base, ok := strings.CutSuffix(endpoint, "/models/user"); ok {
		return d.readCatalog(ctx, "router_models", base, "/models/user", req)
	}
	return d.readCatalog(ctx, "models", strings.TrimSuffix(endpoint, "/models"), "/models", req)
}

func (d *Discoverer) readCatalog(ctx context.Context, kind, base, path string, req DiscoveryRequest) ([]byte, error) {
	key := strings.TrimSpace(req.Secret.APIKey)
	if key == "" || strings.ContainsAny(key, "\r\n\x00") {
		return nil, model.ErrInvalid
	}
	if d.fixture == nil {
		if d.reader == nil {
			return nil, model.ErrUnavailable
		}
		result, err := d.reader.ReadGateway(ctx, contract.GatewayReadRequest{Kind: kind, BaseURL: base, APIKey: key, Headers: req.Headers})
		if err != nil {
			return nil, model.ErrUnavailable
		}
		if result.Status != http.StatusOK {
			return nil, adapter.ClassifyHTTPStatus(&http.Response{StatusCode: result.Status}, "")
		}
		return result.Payload, nil
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, base+path, nil)
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Accept", "application/json")
	switch kind {
	case "anthropic_models":
		httpReq.Header.Set("x-api-key", key)
		httpReq.Header.Set("anthropic-version", "2023-06-01")
	case "google_models":
		httpReq.Header.Set("x-goog-api-key", key)
	default:
		httpReq.Header.Set("Authorization", "Bearer "+key)
	}
	applyExtraHeaders(httpReq, req.Headers)
	resp, err := d.fixture.Do(httpReq, req.AllowPrivate)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, adapter.ClassifyHTTPStatus(resp, "")
	}
	const limit = 4 << 20
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(body) > limit {
		return nil, model.ErrInvalid
	}
	return body, nil
}

func (d *Discoverer) fetchAnthropicModels(ctx context.Context, baseURL string, req DiscoveryRequest) ([]model.CatalogModel, error) {
	if !strings.HasSuffix(baseURL, "/v1") {
		baseURL += "/v1"
	}
	body, err := d.readCatalog(ctx, "anthropic_models", baseURL, "/models?limit=1000", req)
	if err != nil {
		return nil, err
	}
	return parseOpenAICatalogPayload(req.PresetID, model.APIFormatAnthropic, body)
}

func (d *Discoverer) fetchGeminiModels(ctx context.Context, baseURL string, req DiscoveryRequest) ([]model.CatalogModel, error) {
	if !strings.Contains(baseURL, "/v1") {
		baseURL += "/v1beta"
	}
	body, err := d.readCatalog(ctx, "google_models", baseURL, "/models?pageSize=200", req)
	if err != nil {
		return nil, err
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
	if payload.Models == nil {
		return nil, model.ErrUnavailable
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
	if envelope.Data == nil && envelope.Models == nil {
		return nil, model.ErrUnavailable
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
