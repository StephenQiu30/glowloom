package ingress

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/adapter"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// AdminAuthorizer validates whether the current HTTP session belongs to a platform admin.
type AdminAuthorizer func(c *gin.Context) error

// InferenceAuthorizer validates an incoming API key / integration grant token for /api/ai/*.
type InferenceAuthorizer func(c *gin.Context, bearerToken string) (CallContext, error)

// HTTPHandler wires both the OpenRouter-style unified inference endpoints (/api/ai/*)
// and the BeefTV-style foolproof admin configuration endpoints (/api/ai/admin/*).
type HTTPHandler struct {
	Service         *Service
	InternalToken   string
	AgentGatewayURL string
	AuthorizeAdmin  AdminAuthorizer
	AuthorizeAPIKey InferenceAuthorizer
	ResolveLogoURLs func(context.Context, []uuid.UUID) map[uuid.UUID]string
}

func (h *HTTPHandler) attachChannelLogoURLs(ctx context.Context, channels []model.Channel) {
	if h == nil || h.ResolveLogoURLs == nil || len(channels) == 0 {
		return
	}
	seen := make(map[uuid.UUID]struct{}, len(channels))
	ids := make([]uuid.UUID, 0, len(channels))
	for i := range channels {
		id := channels[i].LogoAssetID
		if id == nil || *id == uuid.Nil {
			continue
		}
		if _, ok := seen[*id]; ok {
			continue
		}
		seen[*id] = struct{}{}
		ids = append(ids, *id)
	}
	if len(ids) == 0 {
		return
	}
	urls := h.ResolveLogoURLs(ctx, ids)
	for i := range channels {
		if channels[i].LogoAssetID != nil {
			channels[i].LogoURL = urls[*channels[i].LogoAssetID]
		}
	}
}

// RegisterAdmin mounts the unified admin management endpoints on the session-protected group.
func (h *HTTPHandler) RegisterAdmin(session *gin.RouterGroup) {
	admin := session.Group("/ai/admin")
	admin.Use(h.requireAdmin())
	admin.GET("/billing-config", h.getBillingConfig)
	admin.PUT("/billing-config", h.updateBillingConfig)
	admin.GET("/presets", h.listPresets)
	admin.GET("/channels", h.listChannels)
	admin.POST("/channels/quick-connect", h.quickConnectChannel)
	admin.POST("/channels/fetch-models", h.fetchChannelModels)
	admin.POST("/channels", h.createChannel)
	admin.PUT("/channels/:id", h.updateChannel)
	admin.DELETE("/channels/:id", h.deleteChannel)
	admin.POST("/channels/:id/credentials", h.addCredential)
	admin.PUT("/channels/:id/credentials/:cred_id", h.updateCredential)
	admin.POST("/channels/:id/credentials/:cred_id/test", h.testCredential)
	admin.GET("/models", h.listModels)
	admin.PUT("/models/:id", h.updateModel)
	admin.PUT("/models/batch-enabled", h.batchSetModelsEnabled)
	admin.POST("/models/batch-delete", h.batchDeleteModels)
	admin.DELETE("/models/:id", h.deleteModel)
	admin.POST("/models/:id/routes", h.addModelRoute)
	admin.DELETE("/models/:id/routes/:route_id", h.deleteModelRoute)
	admin.POST("/routes/:route_id/smoke-test", h.smokeTestRoute)
	admin.GET("/requests", h.listRequests)
	admin.GET("/requests/summary", h.getRequestSummary)
	admin.GET("/requests/:id", h.getRequest)
	session.GET("/ai/available-models", h.listAvailableModels)
	session.POST("/ai/quote", h.quoteModel)
}

// RegisterPublic keeps only the embedding route here. Text inference and
// model discovery must go through the execution grant and wallet.
func (h *HTTPHandler) RegisterPublic(api *gin.RouterGroup) {
	api.POST("/ai/embeddings", h.inferenceEmbeddings)
}

func (h *HTTPHandler) requireAdmin() gin.HandlerFunc {
	return func(c *gin.Context) {
		if h.AuthorizeAdmin != nil {
			if err := h.AuthorizeAdmin(c); err != nil {
				writeError(c, model.ErrForbidden)
				c.Abort()
				return
			}
		}
		c.Next()
	}
}

func (h *HTTPHandler) authenticateInference(c *gin.Context) (CallContext, error) {
	token := extractBearerToken(c)
	if token != "" && h.InternalToken != "" && subtle.ConstantTimeCompare([]byte(token), []byte(h.InternalToken)) == 1 {
		meta := CallContext{
			Origin:         firstHeader(c, "X-Glowloom-Origin", "agent"),
			IdempotencyKey: strings.TrimSpace(c.GetHeader("Idempotency-Key")),
		}
		if id, err := uuid.Parse(strings.TrimSpace(c.GetHeader("X-Glowloom-Scope-Id"))); err == nil {
			meta.ScopeID = &id
		}
		if id, err := uuid.Parse(strings.TrimSpace(c.GetHeader("X-Glowloom-Actor-Id"))); err == nil {
			meta.ActorID = &id
		}
		if id, err := uuid.Parse(strings.TrimSpace(c.GetHeader("X-Glowloom-Project-Id"))); err == nil {
			meta.ProjectID = &id
		}
		if id, err := uuid.Parse(strings.TrimSpace(c.GetHeader("X-Glowloom-Run-Id"))); err == nil {
			meta.RunID = &id
		}
		return meta, nil
	}
	if h.AuthorizeAPIKey != nil {
		return h.AuthorizeAPIKey(c, token)
	}
	return CallContext{}, model.ErrUnauthorized
}

// --- Admin Endpoints (BeefTV-Style Foolproof Config) ---

// GatewayPresetsResponse lists all built-in provider presets.
type GatewayPresetsResponse struct {
	Presets []model.ProviderPreset `json:"presets"`
}

// GatewayChannelsResponse lists all configured provider channels.
type GatewayChannelsResponse struct {
	Channels []model.Channel `json:"channels"`
}

// GatewayFetchModelsRequest probes a provider endpoint for available models.
type GatewayFetchModelsRequest struct {
	ChannelID    string            `json:"channel_id,omitempty"`
	PresetID     string            `json:"preset_id,omitempty"`
	APIFormat    model.APIFormat   `json:"api_format,omitempty"`
	BaseURL      string            `json:"base_url,omitempty"`
	APIKey       string            `json:"api_key,omitempty"`
	AccessKeyID  string            `json:"access_key_id,omitempty"`
	SecretKey    string            `json:"secret_key,omitempty"`
	Headers      map[string]string `json:"headers,omitempty"`
	AllowPrivate bool              `json:"allow_private_network,omitempty"`
}

// GatewayAddCredentialRequest creates or rotates a channel credential.
type GatewayAddCredentialRequest struct {
	Name               string `json:"name,omitempty"`
	APIKey             string `json:"api_key,omitempty"`
	AccessKeyID        string `json:"access_key_id,omitempty"`
	SecretKey          string `json:"secret_key,omitempty"`
	QuotaGroup         string `json:"quota_group,omitempty"`
	MaxConcurrency     int    `json:"max_concurrency,omitempty"`
	RPMLimit           int    `json:"rpm_limit,omitempty"`
	Weight             int    `json:"weight,omitempty"`
	RotateCredentialID string `json:"rotate_credential_id,omitempty"`
}

// GatewayUpdateCredentialRequest updates a channel credential's state and quotas.
type GatewayUpdateCredentialRequest struct {
	Name           string                `json:"name,omitempty"`
	State          model.CredentialState `json:"state,omitempty"`
	Weight         int                   `json:"weight,omitempty"`
	MaxConcurrency int                   `json:"max_concurrency,omitempty"`
	RPMLimit       int                   `json:"rpm_limit,omitempty"`
	QuotaGroup     string                `json:"quota_group,omitempty"`
}

// GatewayLogicalModelsResponse lists all unified logical models and their routes.
type GatewayLogicalModelsResponse struct {
	Models []model.LogicalModel `json:"models"`
}

// GatewayRequestLogsResponse lists recent unified gateway request logs.
type GatewayRequestLogsResponse struct {
	Requests []model.RequestLogRecord `json:"requests"`
}

// listPresets godoc
// @Summary 获取内置供应商预设目录
// @Tags ai-gateway
// @ID listAiGatewayPresets
// @Produce json
// @Success 200 {object} GatewayPresetsResponse
// @Router /api/ai/admin/presets [get]
func (h *HTTPHandler) listPresets(c *gin.Context) {
	presets := catalog.BuiltinPresets()
	for i := range presets {
		presets[i].CuratedModels = nil
	}
	c.JSON(http.StatusOK, GatewayPresetsResponse{Presets: presets})
}

// listChannels godoc
// @Summary 获取所有已接入供应商渠道
// @Tags ai-gateway
// @ID listAiGatewayChannels
// @Produce json
// @Success 200 {object} GatewayChannelsResponse
// @Router /api/ai/admin/channels [get]
func (h *HTTPHandler) listChannels(c *gin.Context) {
	channels, err := h.Service.Store.ListChannels(c.Request.Context())
	if err != nil {
		writeError(c, err)
		return
	}
	h.attachChannelLogoURLs(c.Request.Context(), channels)
	c.JSON(http.StatusOK, GatewayChannelsResponse{Channels: channels})
}

// fetchChannelModels godoc
// @Summary 实时探测并拉取供应商可用模型列表
// @Tags ai-gateway
// @ID fetchAiGatewayChannelModels
// @Accept json
// @Produce json
// @Param body body GatewayFetchModelsRequest true "探测参数"
// @Success 200 {object} catalog.DiscoveryResponse
// @Router /api/ai/admin/channels/fetch-models [post]
func (h *HTTPHandler) fetchChannelModels(c *gin.Context) {
	var body GatewayFetchModelsRequest
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %w", model.ErrInvalid, err))
		return
	}
	req := catalog.DiscoveryRequest{
		PresetID:     strings.TrimSpace(body.PresetID),
		APIFormat:    body.APIFormat,
		BaseURL:      strings.TrimSpace(body.BaseURL),
		Headers:      body.Headers,
		AllowPrivate: body.AllowPrivate,
		Secret: model.CredentialSecret{
			APIKey:          strings.TrimSpace(body.APIKey),
			AccessKeyID:     strings.TrimSpace(body.AccessKeyID),
			SecretAccessKey: strings.TrimSpace(body.SecretKey),
		},
	}
	// When re-fetching models for an existing channel without re-pasting the key,
	// unseal the stored credential in a tiny read query BEFORE calling upstream.
	if req.Secret.IsEmpty() && strings.TrimSpace(body.ChannelID) != "" {
		cid, err := uuid.Parse(strings.TrimSpace(body.ChannelID))
		if err != nil {
			writeError(c, fmt.Errorf("%w: invalid channel_id", model.ErrInvalid))
			return
		}
		ch, secret, err := h.Service.Store.GetChannelSecret(c.Request.Context(), cid)
		if err != nil {
			writeError(c, err)
			return
		}
		req.Secret = secret
		if req.PresetID == "" {
			req.PresetID = ch.PresetID
		}
		if req.APIFormat == "" {
			req.APIFormat = ch.APIFormat
		}
		if req.BaseURL == "" {
			req.BaseURL = ch.BaseURL
		}
		if len(req.Headers) == 0 {
			req.Headers = ch.Headers
		}
		if v, ok := ch.ExtraConfig["allow_private_network"].(bool); ok && v {
			req.AllowPrivate = true
		}
	}

	res, err := h.Service.Discoverer.FetchModels(c.Request.Context(), req)
	if err == nil {
		res.Models, err = h.Service.Store.ModelReferences(c.Request.Context(), req, res.Models)
	}
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

// createChannel godoc
// @Summary 新增供应商渠道并绑定已选模型
// @Tags ai-gateway
// @ID createAiGatewayChannel
// @Accept json
// @Produce json
// @Param body body catalog.SaveChannelInput true "渠道配置"
// @Success 201 {object} model.Channel
// @Router /api/ai/admin/channels [post]
func (h *HTTPHandler) createChannel(c *gin.Context) {
	var body catalog.SaveChannelInput
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %w", model.ErrInvalid, err))
		return
	}
	body.ID = uuid.Nil
	ch, err := h.Service.Store.SaveChannelSelection(c.Request.Context(), body)
	if err != nil {
		writeError(c, err)
		return
	}
	one := []model.Channel{ch}
	h.attachChannelLogoURLs(c.Request.Context(), one)
	c.JSON(http.StatusCreated, one[0])
}

// updateChannel godoc
// @Summary 更新供应商渠道及其绑定模型
// @Tags ai-gateway
// @ID updateAiGatewayChannel
// @Accept json
// @Produce json
// @Param id path string true "渠道 ID"
// @Param body body catalog.SaveChannelInput true "渠道更新内容"
// @Success 200 {object} model.Channel
// @Router /api/ai/admin/channels/{id} [put]
func (h *HTTPHandler) updateChannel(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid channel id", model.ErrInvalid))
		return
	}
	var body catalog.SaveChannelInput
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %w", model.ErrInvalid, err))
		return
	}
	body.ID = id
	ch, err := h.Service.Store.SaveChannelSelection(c.Request.Context(), body)
	if err != nil {
		writeError(c, err)
		return
	}
	one := []model.Channel{ch}
	h.attachChannelLogoURLs(c.Request.Context(), one)
	c.JSON(http.StatusOK, one[0])
}

// deleteChannel godoc
// @Summary 删除供应商渠道
// @Tags ai-gateway
// @ID deleteAiGatewayChannel
// @Param id path string true "渠道 ID"
// @Success 204
// @Router /api/ai/admin/channels/{id} [delete]
func (h *HTTPHandler) deleteChannel(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid channel id", model.ErrInvalid))
		return
	}
	if err := h.Service.Store.DeleteChannel(c.Request.Context(), id); err != nil {
		writeError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// addCredential godoc
// @Summary 为渠道新增或轮换凭据密钥
// @Tags ai-gateway
// @ID addAiGatewayChannelCredential
// @Accept json
// @Produce json
// @Param id path string true "渠道 ID"
// @Param body body GatewayAddCredentialRequest true "凭据参数"
// @Success 201 {object} model.Credential
// @Router /api/ai/admin/channels/{id}/credentials [post]
func (h *HTTPHandler) addCredential(c *gin.Context) {
	channelID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid channel id", model.ErrInvalid))
		return
	}
	var body GatewayAddCredentialRequest
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %w", model.ErrInvalid, err))
		return
	}
	var rotateFrom *uuid.UUID
	if strings.TrimSpace(body.RotateCredentialID) != "" {
		parsed, err := uuid.Parse(strings.TrimSpace(body.RotateCredentialID))
		if err != nil {
			writeError(c, fmt.Errorf("%w: invalid rotate_credential_id", model.ErrInvalid))
			return
		}
		rotateFrom = &parsed
	}
	cred, err := h.Service.Store.AddCredential(c.Request.Context(), channelID, catalog.CredentialInput{
		Name: body.Name,
		Secret: model.CredentialSecret{
			APIKey:          strings.TrimSpace(body.APIKey),
			AccessKeyID:     strings.TrimSpace(body.AccessKeyID),
			SecretAccessKey: strings.TrimSpace(body.SecretKey),
		},
		QuotaGroup:     body.QuotaGroup,
		MaxConcurrency: body.MaxConcurrency,
		RPMLimit:       body.RPMLimit,
		Weight:         body.Weight,
	}, rotateFrom)
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusCreated, cred)
}

// updateCredential godoc
// @Summary 调整渠道凭据状态与权重配额
// @Tags ai-gateway
// @ID updateAiGatewayChannelCredential
// @Accept json
// @Produce json
// @Param id path string true "渠道 ID"
// @Param cred_id path string true "凭据 ID"
// @Param body body GatewayUpdateCredentialRequest true "凭据状态"
// @Success 204
// @Router /api/ai/admin/channels/{id}/credentials/{cred_id} [put]
func (h *HTTPHandler) updateCredential(c *gin.Context) {
	channelID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid channel id", model.ErrInvalid))
		return
	}
	credID, err := uuid.Parse(c.Param("cred_id"))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid credential id", model.ErrInvalid))
		return
	}
	var body GatewayUpdateCredentialRequest
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %w", model.ErrInvalid, err))
		return
	}
	if err := h.Service.Store.UpdateCredential(c.Request.Context(), channelID, credID, body.Name, body.State, body.Weight, body.MaxConcurrency, body.RPMLimit, body.QuotaGroup); err != nil {
		writeError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// listModels godoc
// @Summary 获取统一逻辑模型及多渠道路由
// @Tags ai-gateway
// @ID listAiGatewayModels
// @Produce json
// @Param page query int false "页码"
// @Param page_size query int false "每页条数" Enums(10,20,50)
// @Param search query string false "模型或渠道"
// @Param capability query string false "能力"
// @Success 200 {object} catalog.GatewayModelPage
// @Router /api/ai/admin/models [get]
func (h *HTTPHandler) listModels(c *gin.Context) {
	var q catalog.ModelQuery
	if err := c.ShouldBindQuery(&q); err != nil {
		writeError(c, fmt.Errorf("%w: invalid model filters", model.ErrInvalid))
		return
	}
	page, err := h.Service.Store.ListModelPage(c.Request.Context(), q)
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, page)
}

// updateModel godoc
// @Summary 更新逻辑模型开关、定价与路由优先级
// @Tags ai-gateway
// @ID updateAiGatewayModel
// @Accept json
// @Produce json
// @Param id path string true "逻辑模型 ID"
// @Param body body catalog.UpdateLogicalModelInput true "模型与路由更新"
// @Success 204
// @Router /api/ai/admin/models/{id} [put]
func (h *HTTPHandler) updateModel(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid model id", model.ErrInvalid))
		return
	}
	var body catalog.UpdateLogicalModelInput
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %w", model.ErrInvalid, err))
		return
	}
	if err := h.Service.Store.UpdateLogicalModel(c.Request.Context(), id, body); err != nil {
		writeError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// listRequests godoc
// @Summary 查看统一网关请求日志
// @Tags ai-gateway
// @ID listAiGatewayRequests
// @Produce json
// @Param id query string false "请求 ID"
// @Param model query string false "模型编码"
// @Param state query string false "状态"
// @Success 200 {object} GatewayRequestLogsResponse
// @Router /api/ai/admin/requests [get]
func (h *HTTPHandler) listRequests(c *gin.Context) {
	var filterID *uuid.UUID
	if rawID := strings.TrimSpace(c.Query("id")); rawID != "" {
		parsed, err := uuid.Parse(rawID)
		if err != nil {
			writeError(c, fmt.Errorf("%w: invalid request id", model.ErrInvalid))
			return
		}
		filterID = &parsed
	}
	items, err := h.Service.Store.ListRequests(c.Request.Context(), filterID, c.Query("model"), c.Query("state"))
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, GatewayRequestLogsResponse{Requests: items})
}

// getRequest godoc
// @Summary 查看单条网关请求及 Attempt 链路详情
// @Tags ai-gateway
// @ID getAiGatewayRequest
// @Produce json
// @Param id path string true "请求 ID"
// @Success 200 {object} model.RequestLogRecord
// @Router /api/ai/admin/requests/{id} [get]
func (h *HTTPHandler) getRequest(c *gin.Context) {
	id, err := uuid.Parse(strings.TrimSpace(c.Param("id")))
	if err != nil {
		writeError(c, fmt.Errorf("%w: invalid request id", model.ErrInvalid))
		return
	}
	detail, err := h.Service.Store.GetRequestDetail(c.Request.Context(), id)
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, detail)
}

// inferenceEmbeddings godoc
// @Summary OpenAI Embeddings 兼容统一向量接口
// @Tags ai-gateway
// @ID createAiEmbedding
// @Accept json
// @Produce json
// @Param body body object true "Embeddings 请求"
// @Success 200 {object} map[string]any
// @Router /api/ai/embeddings [post]
func (h *HTTPHandler) inferenceEmbeddings(c *gin.Context) {
	meta, err := h.authenticateInference(c)
	if err != nil {
		writeError(c, err)
		return
	}
	// Public SDK callers must not bypass wallet freeze/settlement via unbilled direct embedding dispatch.
	if h.Service == nil || h.Service.Router == nil {
		writeError(c, fmt.Errorf("%w: embeddings must be invoked through the billed execution boundary", model.ErrUnavailable))
		return
	}
	var body struct {
		Model       string          `json:"model"`
		Input       json.RawMessage `json:"input"`
		Dimensions  *int            `json:"dimensions"`
		Instruction string          `json:"instruction"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %w", model.ErrInvalid, err))
		return
	}
	var inputs []string
	var single string
	if json.Unmarshal(body.Input, &single) == nil {
		inputs = []string{single}
	} else if err := json.Unmarshal(body.Input, &inputs); err != nil {
		writeError(c, fmt.Errorf("%w: input must be string or string[]", model.ErrInvalid))
		return
	}
	resp, reqID, err := h.Service.ExecuteEmbedding(c.Request.Context(), meta, model.CanonicalEmbeddingRequest{
		Model:       body.Model,
		Inputs:      inputs,
		Dimensions:  body.Dimensions,
		Instruction: body.Instruction,
	})
	if err != nil {
		writeError(c, err)
		return
	}
	data := make([]gin.H, 0, len(resp.Embeddings))
	for i, vec := range resp.Embeddings {
		data = append(data, gin.H{"object": "embedding", "index": i, "embedding": vec})
	}
	c.Header("X-Glowloom-Request-Id", reqID.String())
	c.JSON(http.StatusOK, gin.H{
		"object": "list",
		"model":  resp.Model,
		"data":   data,
		"usage": gin.H{
			"prompt_tokens": resp.Usage.InputTokens,
			"total_tokens":  resp.Usage.TotalTokens,
		},
	})
}

func extractBearerToken(c *gin.Context) string {
	auth := strings.TrimSpace(c.GetHeader("Authorization"))
	if strings.HasPrefix(strings.ToLower(auth), "bearer ") {
		return strings.TrimSpace(auth[7:])
	}
	if key := strings.TrimSpace(c.GetHeader("X-Api-Key")); key != "" {
		return key
	}
	return ""
}

func firstHeader(c *gin.Context, name, fallback string) string {
	if v := strings.TrimSpace(c.GetHeader(name)); v != "" {
		return v
	}
	return fallback
}

func writeError(c *gin.Context, err error) {
	status := http.StatusInternalServerError
	code := "internal_error"
	var up *adapter.UpstreamError
	switch {
	case errors.As(err, &up):
		if up.StatusCode >= 400 && up.StatusCode < 600 {
			status = up.StatusCode
		} else {
			status = http.StatusBadGateway
		}
		code = up.FailureCode
	case errors.Is(err, model.ErrInvalid), errors.Is(err, model.ErrUnsupportedFeature):
		status = http.StatusBadRequest
		code = "invalid_request"
	case errors.Is(err, model.ErrUnauthorized):
		c.Header("x-should-retry", "false")
		c.JSON(http.StatusUnauthorized, gin.H{
			"type": "error",
			"code": "integration_grant_invalid",
			"error": gin.H{
				"type":    "authentication_error",
				"message": "integration_grant_invalid",
			},
		})
		return
	case errors.Is(err, model.ErrForbidden):
		status = http.StatusForbidden
		code = "forbidden"
	case errors.Is(err, model.ErrNotFound):
		status = http.StatusNotFound
		code = "not_found"
	case errors.Is(err, model.ErrConflict):
		status = http.StatusConflict
		code = "conflict"
	case errors.Is(err, model.ErrUnavailable):
		status = http.StatusServiceUnavailable
		code = "service_unavailable"
	}
	c.JSON(status, gin.H{
		"code":    code,
		"message": err.Error(),
		"error": gin.H{
			"code":    code,
			"message": err.Error(),
		},
	})
}
