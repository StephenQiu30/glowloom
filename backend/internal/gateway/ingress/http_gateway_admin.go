package ingress

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/pricing"
)

// GatewayBillingConfigUpdateRequest updates global USD->CNY exchange rate and default sale multiplier.
type GatewayBillingConfigUpdateRequest struct {
	USDToCNYRate          string `json:"usd_to_cny_rate" binding:"required"`
	DefaultSaleMultiplier string `json:"default_sale_multiplier" binding:"required"`
}

// GatewayQuickConnectRequest enables one-step onboarding with just preset + API key.
type GatewayQuickConnectRequest struct {
	PresetID     string            `json:"preset_id" binding:"required"`
	APIKey       string            `json:"api_key,omitempty"`
	AccessKeyID  string            `json:"access_key_id,omitempty"`
	SecretKey    string            `json:"secret_key,omitempty"`
	BaseURL      string            `json:"base_url,omitempty"`
	Name         string            `json:"name,omitempty"`
	APIFormat    model.APIFormat   `json:"api_format,omitempty"`
	Headers      map[string]string `json:"headers,omitempty"`
	AllowPrivate bool              `json:"allow_private_network,omitempty"`
}

// GatewayQuickConnectResponse returns the created channel and auto-activated model counts.
type GatewayQuickConnectResponse struct {
	Channel        model.Channel `json:"channel"`
	LatencyMS      int64         `json:"latency_ms"`
	TotalModels    int           `json:"total_models"`
	ActivatedCount int           `json:"activated_count"`
	PendingCount   int           `json:"pending_count"`
	Source         string        `json:"source"`
}

// GatewayProbeResult reports lightweight credential or route connectivity test outcome.
type GatewayProbeResult struct {
	OK           bool   `json:"ok"`
	StatusCode   int    `json:"status_code,omitempty"`
	LatencyMS    int64  `json:"latency_ms"`
	TTFTMS       int64  `json:"ttft_ms,omitempty"`
	ModelCount   int    `json:"model_count,omitempty"`
	Preview      string `json:"preview,omitempty"`
	ErrorMessage string `json:"error_message,omitempty"`
}

// GatewayQuoteRequest asks for an exact pre-flight credit quote.
type GatewayQuoteRequest struct {
	ModelCode         string `json:"model_code" binding:"required"`
	InputTokens       int64  `json:"input_tokens,omitempty"`
	CachedInputTokens int64  `json:"cached_input_tokens,omitempty"`
	CacheWriteTokens  int64  `json:"cache_write_tokens,omitempty"`
	OutputTokens      int64  `json:"output_tokens,omitempty"`
	Count             int64  `json:"count,omitempty"`
	Seconds           int64  `json:"seconds,omitempty"`
	OptionKey         string `json:"option_key,omitempty"`
	ReferenceCount    int64  `json:"reference_count,omitempty"`
	UpstreamCost      string `json:"upstream_cost,omitempty"`
	UpstreamCurrency  string `json:"upstream_currency,omitempty"`
}

// GatewayQuoteResponse returns exact credit pricing aligned with Hold and Settle.
type GatewayQuoteResponse struct {
	ModelCode           string `json:"model_code"`
	Currency            string `json:"currency"`
	SaleMicros          int64  `json:"sale_micros"`
	Credits             int64  `json:"credits"`
	EffectiveFX         string `json:"effective_fx"`
	EffectiveMultiplier string `json:"effective_multiplier"`
	DisplayUnitSummary  string `json:"display_unit_summary"`
	Deterministic       bool   `json:"deterministic"`
}

// @Tags ai-gateway
// @ID getGatewayBillingConfig
// @Produce json
// @Success 200 {object} model.BillingConfig
// @Router /api/ai/admin/billing-config [get]
func (h *HTTPHandler) getBillingConfig(c *gin.Context) {
	cfg, err := h.Service.Store.GetBillingConfig(c.Request.Context())
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, cfg)
}

// @Tags ai-gateway
// @ID updateGatewayBillingConfig
// @Produce json
// @Accept json
// @Param body body GatewayBillingConfigUpdateRequest true "请求"
// @Success 200 {object} model.BillingConfig
// @Router /api/ai/admin/billing-config [put]
func (h *HTTPHandler) updateBillingConfig(c *gin.Context) {
	var body GatewayBillingConfigUpdateRequest
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %w", model.ErrInvalid, err))
		return
	}
	cfg, err := h.Service.Store.UpdateBillingConfig(c.Request.Context(), body.USDToCNYRate, body.DefaultSaleMultiplier, nil)
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, cfg)
}

// @Tags ai-gateway
// @ID getAiGatewayRequestSummary
// @Produce json
// @Param model query string false "模型"
// @Param state query string false "状态"
// @Success 200 {object} model.RequestAnalyticsSummary
// @Router /api/ai/admin/requests/summary [get]
func (h *HTTPHandler) getRequestSummary(c *gin.Context) {
	summary, err := h.Service.Store.GetRequestAnalyticsSummary(c.Request.Context(), c.Query("model"), c.Query("state"))
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, summary)
}

// GatewayBatchDeleteRequest specifies the selected logical models.
type GatewayBatchDeleteRequest struct {
	IDs []uuid.UUID `json:"ids"`
}

// @Tags ai-gateway
// @ID batchDeleteGatewayModels
// @Produce json
// @Param page query int false "页码"
// @Param page_size query int false "每页条数" Enums(10,20,50)
// @Param search query string false "模型或渠道"
// @Param capability query string false "能力"
// @Accept json
// @Param body body GatewayBatchDeleteRequest true "请求"
// @Success 200 {object} catalog.GatewayModelPage
// @Success 204
// @Router /api/ai/admin/models/batch-delete [post]
func (h *HTTPHandler) batchDeleteModels(c *gin.Context) {
	var body GatewayBatchDeleteRequest
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, model.ErrInvalid)
		return
	}
	h.writeModelChange(c, func() error { return h.Service.Store.DeleteLogicalModels(c.Request.Context(), body.IDs) })
}

// @Tags ai-gateway
// @ID deleteGatewayModel
// @Produce json
// @Param id path string true "id"
// @Param page query int false "页码"
// @Param page_size query int false "每页条数" Enums(10,20,50)
// @Param search query string false "模型或渠道"
// @Param capability query string false "能力"
// @Success 200 {object} catalog.GatewayModelPage
// @Success 204
// @Router /api/ai/admin/models/{id} [delete]
func (h *HTTPHandler) deleteModel(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid model id", model.ErrInvalid))
		return
	}
	h.writeModelChange(c, func() error { return h.Service.Store.DeleteLogicalModel(c.Request.Context(), id) })
}

// @Tags ai-gateway
// @ID addGatewayModelRoute
// @Produce json
// @Param id path string true "id"
// @Accept json
// @Param body body catalog.AddModelRouteInput true "请求"
// @Success 201 {object} model.LogicalModelRoute
// @Router /api/ai/admin/models/{id}/routes [post]
func (h *HTTPHandler) addModelRoute(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid model id", model.ErrInvalid))
		return
	}
	var body catalog.AddModelRouteInput
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %w", model.ErrInvalid, err))
		return
	}
	rt, err := h.Service.Store.AddModelRoute(c.Request.Context(), id, body)
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusCreated, rt)
}

// @Tags ai-gateway
// @ID deleteGatewayModelRoute
// @Produce json
// @Param id path string true "id"
// @Param route_id path string true "route_id"
// @Success 204
// @Router /api/ai/admin/models/{id}/routes/{route_id} [delete]
func (h *HTTPHandler) deleteModelRoute(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid model id", model.ErrInvalid))
		return
	}
	routeID, err := uuid.Parse(c.Param("route_id"))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid route id", model.ErrInvalid))
		return
	}
	if err := h.Service.Store.DeleteModelRoute(c.Request.Context(), id, routeID); err != nil {
		writeError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// @Summary 查询可用模型
// @ID listAvailableGatewayModels
// @Tags ai-gateway
// @Produce json
// @Success 200 {object} GatewayLogicalModelsResponse
// @Router /api/ai/available-models [get]
func (h *HTTPHandler) listAvailableModels(c *gin.Context) {
	models, err := h.Service.Store.ListLogicalModels(c.Request.Context(), true)
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, GatewayLogicalModelsResponse{Models: models})
}

// @Summary 预估模型调用积分
// @ID quoteGatewayModel
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body GatewayQuoteRequest true "用量"
// @Success 200 {object} GatewayQuoteResponse
// @Router /api/ai/quote [post]
func (h *HTTPHandler) quoteModel(c *gin.Context) {
	var body GatewayQuoteRequest
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %w", model.ErrInvalid, err))
		return
	}
	lm, eval, err := h.Service.Store.QuoteLogicalModel(c.Request.Context(), body.ModelCode, pricing.UsageInput{
		InputTokens:       body.InputTokens,
		CachedInputTokens: body.CachedInputTokens,
		CacheWriteTokens:  body.CacheWriteTokens,
		OutputTokens:      body.OutputTokens,
		Count:             body.Count,
		Seconds:           body.Seconds,
		OptionKey:         body.OptionKey,
		ReferenceCount:    body.ReferenceCount,
		UpstreamCost:      body.UpstreamCost,
		UpstreamCurrency:  body.UpstreamCurrency,
	})
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, GatewayQuoteResponse{
		ModelCode:           lm.Code,
		Currency:            "CNY",
		SaleMicros:          eval.SaleMicros,
		Credits:             eval.Credits,
		EffectiveFX:         eval.EffectiveFX,
		EffectiveMultiplier: eval.EffectiveMultiplier,
		DisplayUnitSummary:  eval.DisplayUnitSummary,
		Deterministic:       eval.Deterministic,
	})
}

// @Tags ai-gateway
// @ID quickConnectAiGatewayChannel
// @Produce json
// @Accept json
// @Param body body GatewayQuickConnectRequest true "请求"
// @Success 201 {object} GatewayQuickConnectResponse
// @Router /api/ai/admin/channels/quick-connect [post]
func (h *HTTPHandler) quickConnectChannel(c *gin.Context) {
	var body GatewayQuickConnectRequest
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %w", model.ErrInvalid, err))
		return
	}
	preset, hasPreset := catalog.FindPreset(body.PresetID)
	format := body.APIFormat
	baseURL := strings.TrimSpace(body.BaseURL)
	name := strings.TrimSpace(body.Name)
	headers := body.Headers
	if hasPreset {
		if format == "" {
			format = preset.APIFormat
		}
		if baseURL == "" {
			baseURL = preset.DefaultBaseURL
		}
		if name == "" {
			name = preset.Name
		}
		if len(headers) == 0 && len(preset.DefaultHeaders) > 0 {
			headers = preset.DefaultHeaders
		}
	}
	if format == "" {
		format = model.APIFormatOpenAI
	}
	if name == "" {
		name = body.PresetID
	}
	secret := model.CredentialSecret{
		APIKey:          strings.TrimSpace(body.APIKey),
		AccessKeyID:     strings.TrimSpace(body.AccessKeyID),
		SecretAccessKey: strings.TrimSpace(body.SecretKey),
	}
	if secret.IsEmpty() {
		writeError(c, fmt.Errorf("%w: api_key is required", model.ErrInvalid))
		return
	}

	start := time.Now()
	discovered, source, err := h.discoverModelsWithAgent(c.Request.Context(), catalog.DiscoveryRequest{
		PresetID:     body.PresetID,
		APIFormat:    format,
		BaseURL:      baseURL,
		Secret:       secret,
		Headers:      headers,
		AllowPrivate: body.AllowPrivate || h.Service.AllowLocal,
	})
	latencyMS := time.Since(start).Milliseconds()
	if err != nil {
		c.JSON(http.StatusBadGateway, GatewayProbeResult{
			OK:           false,
			LatencyMS:    latencyMS,
			ErrorMessage: err.Error(),
		})
		return
	}

	selections := make([]model.ChannelModelSelection, 0, len(discovered))
	for _, dm := range discovered {
		selections = append(selections, model.ChannelModelSelection{
			UpstreamModelID: dm.ID,
			LogicalCode:     dm.LogicalCode,
			DisplayName:     dm.DisplayName,
			Capability:      dm.Capability,
			Protocol:        dm.Protocol,
			Enabled:         true,
			Priority:        0,
			Weight:          100,
			Variants:        dm.Variants,
			CapabilitySpec:  dm.CapabilitySpec,
			DefaultOptions:  dm.DefaultOptions,
		})
	}

	enabled := true
	ch, err := h.Service.Store.SaveChannel(c.Request.Context(), catalog.SaveChannelInput{
		Name:           name,
		PresetID:       body.PresetID,
		APIFormat:      format,
		BaseURL:        baseURL,
		Enabled:        &enabled,
		Headers:        headers,
		APIKey:         secret.APIKey,
		AccessKeyID:    secret.AccessKeyID,
		SecretKey:      secret.SecretAccessKey,
		SelectedModels: selections,
	})
	if err != nil {
		writeError(c, err)
		return
	}
	if len(ch.Credentials) > 0 {
		_ = h.Service.Store.MarkCredentialVerified(c.Request.Context(), ch.Credentials[0].ID)
	}
	c.JSON(http.StatusCreated, GatewayQuickConnectResponse{
		Channel:        ch,
		LatencyMS:      latencyMS,
		TotalModels:    len(selections),
		ActivatedCount: 0,
		PendingCount:   len(selections),
		Source:         source,
	})
}

// @Tags ai-gateway
// @ID testAiGatewayCredential
// @Produce json
// @Param id path string true "id"
// @Param cred_id path string true "cred_id"
// @Success 200 {object} GatewayProbeResult
// @Router /api/ai/admin/channels/{id}/credentials/{cred_id}/test [post]
func (h *HTTPHandler) testCredential(c *gin.Context) {
	chID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid channel id", model.ErrInvalid))
		return
	}
	credID, err := uuid.Parse(c.Param("cred_id"))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid credential id", model.ErrInvalid))
		return
	}
	ch, cred, secret, err := h.Service.Store.GetChannelAndCredential(c.Request.Context(), chID, credID)
	if err != nil {
		writeError(c, err)
		return
	}
	start := time.Now()
	models, _, probeErr := h.discoverModelsWithAgent(c.Request.Context(), catalog.DiscoveryRequest{
		PresetID:     ch.PresetID,
		APIFormat:    ch.APIFormat,
		BaseURL:      ch.BaseURL,
		Secret:       secret,
		Headers:      ch.Headers,
		AllowPrivate: h.Service.AllowLocal,
	})
	latencyMS := time.Since(start).Milliseconds()
	if probeErr != nil {
		c.JSON(http.StatusOK, GatewayProbeResult{
			OK:           false,
			LatencyMS:    latencyMS,
			ErrorMessage: probeErr.Error(),
		})
		return
	}
	_ = h.Service.Store.MarkCredentialVerified(c.Request.Context(), cred.ID)
	c.JSON(http.StatusOK, GatewayProbeResult{
		OK:         true,
		StatusCode: http.StatusOK,
		LatencyMS:  latencyMS,
		ModelCount: len(models),
	})
}

// @Tags ai-gateway
// @ID smokeTestAiGatewayRoute
// @Produce json
// @Param route_id path string true "route_id"
// @Success 200 {object} GatewayProbeResult
// @Router /api/ai/admin/routes/{route_id}/smoke-test [post]
func (h *HTTPHandler) smokeTestRoute(c *gin.Context) {
	routeID, err := uuid.Parse(c.Param("route_id"))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid route id", model.ErrInvalid))
		return
	}
	rt, ch, secret, err := h.Service.Store.GetRouteTarget(c.Request.Context(), routeID)
	if err != nil {
		writeError(c, err)
		return
	}
	start := time.Now()
	// Delegate to Agent Pi-Native smoke-test endpoint if configured.
	if h.AgentGatewayURL != "" {
		res, err := h.callAgentSmokeTest(c.Request.Context(), ch, rt, secret)
		if err == nil {
			c.JSON(http.StatusOK, res)
			return
		}
	}
	// Direct lightweight HTTP check fallback when agent gateway URL is unset.
	res, probeErr := h.Service.Discoverer.FetchModels(c.Request.Context(), catalog.DiscoveryRequest{
		PresetID:     ch.PresetID,
		APIFormat:    ch.APIFormat,
		BaseURL:      ch.BaseURL,
		Secret:       secret,
		Headers:      ch.Headers,
		AllowPrivate: h.Service.AllowLocal,
	})
	latencyMS := time.Since(start).Milliseconds()
	if probeErr != nil {
		c.JSON(http.StatusOK, GatewayProbeResult{
			OK:           false,
			LatencyMS:    latencyMS,
			ErrorMessage: probeErr.Error(),
		})
		return
	}
	models := res.Models
	found := false
	for _, m := range models {
		if strings.EqualFold(m.ID, rt.UpstreamModelID) {
			found = true
			break
		}
	}
	preview := fmt.Sprintf("渠道连通正常（%d 个模型）", len(models))
	if found {
		preview = fmt.Sprintf("上游型号 %s 已确认在线", rt.UpstreamModelID)
	}
	c.JSON(http.StatusOK, GatewayProbeResult{
		OK:         true,
		StatusCode: http.StatusOK,
		LatencyMS:  latencyMS,
		TTFTMS:     latencyMS,
		ModelCount: len(models),
		Preview:    preview,
	})
}

func (h *HTTPHandler) discoverModelsWithAgent(ctx context.Context, in catalog.DiscoveryRequest) ([]model.CatalogModel, string, error) {
	// Fetch live models first via Discoverer; enrich capabilities from Agent's Pi-Native catalog when available.
	res, err := h.Service.Discoverer.FetchModels(ctx, in)
	if err != nil {
		return nil, res.Source, err
	}
	models := res.Models
	source := res.Source
	if h.AgentGatewayURL != "" {
		if piModels, piErr := h.fetchAgentPiCatalog(ctx, in.PresetID); piErr == nil && len(piModels) > 0 {
			byID := make(map[string]model.CatalogModel, len(piModels))
			for _, pm := range piModels {
				byID[strings.ToLower(pm.ID)] = pm
			}
			for i := range models {
				if pm, ok := byID[strings.ToLower(models[i].ID)]; ok {
					if models[i].ContextWindow == 0 && pm.ContextWindow > 0 {
						models[i].ContextWindow = pm.ContextWindow
					}
					if models[i].MaxOutputTokens == 0 && pm.MaxOutputTokens > 0 {
						models[i].MaxOutputTokens = pm.MaxOutputTokens
					}
					if models[i].DisplayName == "" && pm.DisplayName != "" {
						models[i].DisplayName = pm.DisplayName
					}
				}
			}
		}
	}
	models, err = h.Service.Store.ModelReferences(ctx, in, models)
	return models, source, err
}

var internalAgentHTTPClient = &http.Client{
	Transport: &http.Transport{
		MaxIdleConns:        32,
		MaxIdleConnsPerHost: 16,
		IdleConnTimeout:     60 * time.Second,
	},
}

func (h *HTTPHandler) fetchAgentPiCatalog(ctx context.Context, provider string) ([]model.CatalogModel, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	url := strings.TrimRight(h.AgentGatewayURL, "/") + "/internal/gateway/pi-catalog?provider=" + strings.TrimSpace(provider)
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	if h.InternalToken != "" {
		req.Header.Set("Authorization", "Bearer "+h.InternalToken)
	}
	resp, err := internalAgentHTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() {
		if err := resp.Body.Close(); err != nil {
			slog.WarnContext(ctx, "closing agent response", "error", err)
		}
	}()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("agent pi-catalog status %d", resp.StatusCode)
	}
	var payload struct {
		Models []model.CatalogModel `json:"models"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&payload); err != nil {
		return nil, err
	}
	return payload.Models, nil
}

func (h *HTTPHandler) callAgentSmokeTest(ctx context.Context, ch model.Channel, rt model.LogicalModelRoute, secret model.CredentialSecret) (GatewayProbeResult, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	allowPrivate := h.Service.AllowLocal
	if v, ok := ch.ExtraConfig["allow_private_network"].(bool); ok && v {
		allowPrivate = true
	}
	url := strings.TrimRight(h.AgentGatewayURL, "/") + "/internal/gateway/smoke-test"
	body, _ := json.Marshal(map[string]any{
		"provider":              ch.PresetID,
		"api_format":            ch.APIFormat,
		"protocol":              rt.Protocol,
		"base_url":              ch.BaseURL,
		"upstream_model_id":     rt.UpstreamModelID,
		"api_key":               secret.APIKey,
		"headers":               ch.Headers,
		"allow_private_network": allowPrivate,
	})
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return GatewayProbeResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	if h.InternalToken != "" {
		req.Header.Set("Authorization", "Bearer "+h.InternalToken)
	}
	resp, err := internalAgentHTTPClient.Do(req)
	if err != nil {
		return GatewayProbeResult{}, err
	}
	defer func() {
		if err := resp.Body.Close(); err != nil {
			slog.WarnContext(ctx, "closing agent response", "error", err)
		}
	}()
	if resp.StatusCode != http.StatusOK {
		return GatewayProbeResult{}, fmt.Errorf("agent smoke-test status %d", resp.StatusCode)
	}
	var out GatewayProbeResult
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil {
		return GatewayProbeResult{}, err
	}
	return out, nil
}

// GatewayBatchEnabledRequest specifies the selected logical models.
type GatewayBatchEnabledRequest struct {
	IDs     []uuid.UUID `json:"ids"`
	Enabled *bool       `json:"enabled"`
}

// @Tags ai-gateway
// @ID setGatewayModelsEnabled
// @Produce json
// @Param page query int false "页码"
// @Param page_size query int false "每页条数" Enums(10,20,50)
// @Param search query string false "模型或渠道"
// @Param capability query string false "能力"
// @Accept json
// @Param body body GatewayBatchEnabledRequest true "请求"
// @Success 200 {object} catalog.GatewayModelPage
// @Success 204
// @Router /api/ai/admin/models/batch-enabled [put]
func (h *HTTPHandler) batchSetModelsEnabled(c *gin.Context) {
	var body GatewayBatchEnabledRequest
	if err := c.ShouldBindJSON(&body); err != nil || body.Enabled == nil {
		writeError(c, model.ErrInvalid)
		return
	}
	h.writeModelChange(c, func() error {
		return h.Service.Store.SetLogicalModelsEnabled(c.Request.Context(), body.IDs, *body.Enabled)
	})
}

// Validate filters before the write. A failed read after commit must never
// report the mutation as failed or invite a duplicate submission.
func (h *HTTPHandler) writeModelChange(c *gin.Context, change func() error) {
	var q catalog.ModelQuery
	withPage := c.Request.URL.RawQuery != ""
	if withPage && c.ShouldBindQuery(&q) != nil {
		writeError(c, model.ErrInvalid)
		return
	}
	if err := change(); err != nil {
		writeError(c, err)
		return
	}
	if withPage {
		page, err := h.Service.Store.ListModelPage(c.Request.Context(), q)
		if err == nil {
			c.JSON(http.StatusOK, page)
			return
		}
		_ = c.Error(err)
	}
	c.Status(http.StatusNoContent)
}
