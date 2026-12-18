package ingress

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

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
	Service          *Service
	InternalToken    string
	AuthorizeAdmin   AdminAuthorizer
	AuthorizeAPIKey  InferenceAuthorizer
}

// RegisterAdmin mounts the unified BeefTV-style admin management endpoints on the session-protected group.
func (h *HTTPHandler) RegisterAdmin(session *gin.RouterGroup) {
	admin := session.Group("/ai/admin")
	admin.Use(h.requireAdmin())
	admin.GET("/presets", h.listPresets)
	admin.GET("/channels", h.listChannels)
	admin.POST("/channels/fetch-models", h.fetchChannelModels)
	admin.POST("/channels", h.createChannel)
	admin.PUT("/channels/:id", h.updateChannel)
	admin.DELETE("/channels/:id", h.deleteChannel)
	admin.POST("/channels/:id/credentials", h.addCredential)
	admin.PUT("/channels/:id/credentials/:cred_id", h.updateCredential)
	admin.GET("/models", h.listModels)
	admin.PUT("/models/:id", h.updateModel)
	admin.GET("/requests", h.listRequests)
	admin.GET("/requests/:id", h.getRequest)
}

// RegisterPublic mounts the OpenRouter-style unified inference endpoints (/api/ai/*).
// Accepts BOTH internal service tokens (NestJS Agent) and external platform API keys.
func (h *HTTPHandler) RegisterPublic(api *gin.RouterGroup) {
	ai := api.Group("/ai")
	ai.GET("/models", h.inferenceListModels)
	ai.POST("/chat/completions", h.inferenceChatCompletions)
	ai.POST("/responses", h.inferenceResponses)
	ai.POST("/messages", h.inferenceMessages)
	ai.POST("/embeddings", h.inferenceEmbeddings)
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
	c.JSON(http.StatusOK, GatewayPresetsResponse{Presets: catalog.BuiltinPresets()})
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
		writeError(c, fmt.Errorf("%w: %v", model.ErrInvalid, err))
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
		writeError(c, fmt.Errorf("%w: %v", model.ErrInvalid, err))
		return
	}
	body.ID = uuid.Nil
	ch, err := h.Service.Store.SaveChannel(c.Request.Context(), body)
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusCreated, ch)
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
		writeError(c, fmt.Errorf("%w: %v", model.ErrInvalid, err))
		return
	}
	body.ID = id
	ch, err := h.Service.Store.SaveChannel(c.Request.Context(), body)
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, ch)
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
		writeError(c, fmt.Errorf("%w: %v", model.ErrInvalid, err))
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
		writeError(c, fmt.Errorf("%w: %v", model.ErrInvalid, err))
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
// @Success 200 {object} GatewayLogicalModelsResponse
// @Router /api/ai/admin/models [get]
func (h *HTTPHandler) listModels(c *gin.Context) {
	models, err := h.Service.Store.ListLogicalModels(c.Request.Context(), false)
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(http.StatusOK, GatewayLogicalModelsResponse{Models: models})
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
		writeError(c, fmt.Errorf("%w: %v", model.ErrInvalid, err))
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

// --- OpenRouter-Style Public & Internal Inference Endpoints (/api/ai/*) ---

// inferenceListModels godoc
// @Summary 列出统一网关已启用的可用模型
// @Tags ai-gateway
// @ID listAiIntegrationModels
// @Produce json
// @Success 200 {object} map[string]any
// @Router /api/ai/models [get]
func (h *HTTPHandler) inferenceListModels(c *gin.Context) {
	if _, err := h.authenticateInference(c); err != nil {
		writeError(c, err)
		return
	}
	models, err := h.Service.Store.ListLogicalModels(c.Request.Context(), true)
	if err != nil {
		writeError(c, err)
		return
	}
	data := make([]gin.H, 0, len(models))
	for _, m := range models {
		data = append(data, gin.H{
			"id":         m.Code,
			"object":     "model",
			"created":    m.CreatedAt.Unix(),
			"owned_by":   "glowloom",
			"name":       m.Name,
			"capability": m.Capability,
		})
	}
	c.JSON(http.StatusOK, gin.H{"object": "list", "data": data})
}

// inferenceChatCompletions godoc
// @Summary OpenAI Chat 兼容统一对话接口
// @Tags ai-gateway
// @ID createAiChatCompletion
// @Accept json
// @Produce json
// @Param body body object true "Chat Completions 请求"
// @Success 200 {object} map[string]any
// @Router /api/ai/chat/completions [post]
func (h *HTTPHandler) inferenceChatCompletions(c *gin.Context) {
	meta, err := h.authenticateInference(c)
	if err != nil {
		writeError(c, err)
		return
	}
	var req model.CanonicalChatRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		writeError(c, fmt.Errorf("%w: %v", model.ErrInvalid, err))
		return
	}
	if !req.Stream {
		resp, reqID, err := h.Service.ExecuteChat(c.Request.Context(), meta, req)
		if err != nil {
			writeError(c, err)
			return
		}
		c.Header("X-Glowloom-Request-Id", reqID.String())
		c.JSON(http.StatusOK, formatOpenAIChatResponse(resp))
		return
	}

	// Streaming OpenAI Chat Completions with strict single terminal frame after settlement barrier.
	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-cache")
	c.Header("Connection", "keep-alive")
	flusher, _ := c.Writer.(http.Flusher)

	resp, reqID, err := h.Service.StreamChat(c.Request.Context(), meta, req, func(ch model.CanonicalStreamChunk) error {
		if ch.TextDelta == "" && ch.ReasoningDelta == "" && !ch.HasToolCallDelta {
			return nil
		}
		delta := gin.H{}
		if ch.TextDelta != "" {
			delta["content"] = ch.TextDelta
		}
		if ch.ReasoningDelta != "" {
			delta["reasoning_content"] = ch.ReasoningDelta
		}
		if ch.HasToolCallDelta {
			fn := gin.H{}
			if ch.ToolCallName != "" {
				fn["name"] = ch.ToolCallName
			}
			if ch.ToolCallArgsDelta != "" {
				fn["arguments"] = ch.ToolCallArgsDelta
			}
			tc := gin.H{"index": ch.ToolCallIndex, "type": "function", "function": fn}
			if ch.ToolCallID != "" {
				tc["id"] = ch.ToolCallID
			}
			delta["tool_calls"] = []gin.H{tc}
		}
		writeSSEJSON(c, gin.H{
			"id":      ch.ID,
			"object":  "chat.completion.chunk",
			"created": time.Now().Unix(),
			"model":   req.Model,
			"choices": []gin.H{{"index": 0, "delta": delta, "finish_reason": nil}},
		})
		if flusher != nil {
			flusher.Flush()
		}
		return nil
	})
	if err != nil {
		writeSSEJSON(c, gin.H{"error": gin.H{"message": err.Error(), "request_id": reqID.String()}})
		if flusher != nil {
			flusher.Flush()
		}
		return
	}
	// Single final chunk with finish_reason + normalized usage, followed by single [DONE].
	writeSSEJSON(c, gin.H{
		"id":      resp.ID,
		"object":  "chat.completion.chunk",
		"created": time.Now().Unix(),
		"model":   resp.Model,
		"choices": []gin.H{{"index": 0, "delta": gin.H{}, "finish_reason": resp.FinishReason}},
		"usage":   formatOpenAIUsage(resp.Usage),
	})
	_, _ = c.Writer.Write([]byte("data: [DONE]\n\n"))
	if flusher != nil {
		flusher.Flush()
	}
}

// inferenceResponses godoc
// @Summary OpenAI Responses 兼容统一推理接口
// @Tags ai-gateway
// @ID createAiResponse
// @Accept json
// @Produce json
// @Param body body object true "Responses 请求"
// @Success 200 {object} map[string]any
// @Router /api/ai/responses [post]
func (h *HTTPHandler) inferenceResponses(c *gin.Context) {
	meta, err := h.authenticateInference(c)
	if err != nil {
		writeError(c, err)
		return
	}
	var body struct {
		Model           string          `json:"model"`
		Instructions    string          `json:"instructions"`
		Input           json.RawMessage `json:"input"`
		MaxOutputTokens *int            `json:"max_output_tokens"`
		Temperature     *float64        `json:"temperature"`
		TopP            *float64        `json:"top_p"`
		Stream          bool            `json:"stream"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %v", model.ErrInvalid, err))
		return
	}
	msgs := make([]model.CanonicalMessage, 0, 2)
	if body.Instructions != "" {
		raw, _ := json.Marshal(body.Instructions)
		msgs = append(msgs, model.CanonicalMessage{Role: "system", Content: raw})
	}
	msgs = append(msgs, model.CanonicalMessage{Role: "user", Content: body.Input})
	req := model.CanonicalChatRequest{
		Model:       body.Model,
		Messages:    msgs,
		MaxTokens:   body.MaxOutputTokens,
		Temperature: body.Temperature,
		TopP:        body.TopP,
		Stream:      body.Stream,
	}
	resp, reqID, err := h.Service.ExecuteChat(c.Request.Context(), meta, req)
	if err != nil {
		writeError(c, err)
		return
	}
	c.Header("X-Glowloom-Request-Id", reqID.String())
	c.JSON(http.StatusOK, gin.H{
		"id":          resp.ID,
		"object":      "response",
		"model":       resp.Model,
		"status":      "completed",
		"output_text": resp.Content,
		"output": []gin.H{{
			"type":    "message",
			"role":    "assistant",
			"content": []gin.H{{"type": "output_text", "text": resp.Content}},
		}},
		"usage": gin.H{
			"input_tokens":  resp.Usage.InputTokens,
			"output_tokens": resp.Usage.OutputTokens,
			"total_tokens":  resp.Usage.TotalTokens,
		},
	})
}

// inferenceMessages godoc
// @Summary Anthropic Messages 兼容统一推理接口
// @Tags ai-gateway
// @ID createAiMessage
// @Accept json
// @Produce json
// @Param body body object true "Messages 请求"
// @Success 200 {object} map[string]any
// @Router /api/ai/messages [post]
func (h *HTTPHandler) inferenceMessages(c *gin.Context) {
	meta, err := h.authenticateInference(c)
	if err != nil {
		writeError(c, err)
		return
	}
	var body struct {
		Model         string                   `json:"model"`
		System        json.RawMessage          `json:"system"`
		Messages      []model.CanonicalMessage `json:"messages"`
		MaxTokens     int                      `json:"max_tokens"`
		Temperature   *float64                 `json:"temperature"`
		TopP          *float64                 `json:"top_p"`
		StopSequences []string                 `json:"stop_sequences"`
		Stream        bool                     `json:"stream"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %v", model.ErrInvalid, err))
		return
	}
	msgs := make([]model.CanonicalMessage, 0, len(body.Messages)+1)
	if len(body.System) > 0 && string(body.System) != "null" {
		msgs = append(msgs, model.CanonicalMessage{Role: "system", Content: body.System})
	}
	msgs = append(msgs, body.Messages...)
	var maxTok *int
	if body.MaxTokens > 0 {
		maxTok = &body.MaxTokens
	}
	req := model.CanonicalChatRequest{
		Model:       body.Model,
		Messages:    msgs,
		MaxTokens:   maxTok,
		Temperature: body.Temperature,
		TopP:        body.TopP,
		Stop:        body.StopSequences,
		Stream:      body.Stream,
	}
	if !body.Stream {
		resp, reqID, err := h.Service.ExecuteChat(c.Request.Context(), meta, req)
		if err != nil {
			writeError(c, err)
			return
		}
		c.Header("X-Glowloom-Request-Id", reqID.String())
		c.JSON(http.StatusOK, gin.H{
			"id":          resp.ID,
			"type":        "message",
			"role":        "assistant",
			"model":       resp.Model,
			"content":     []gin.H{{"type": "text", "text": resp.Content}},
			"stop_reason": "end_turn",
			"usage": gin.H{
				"input_tokens":  resp.Usage.InputTokens,
				"output_tokens": resp.Usage.OutputTokens,
			},
		})
		return
	}

	// Full Anthropic SSE lifecycle: message_start -> content_block_start -> content_block_delta -> content_block_stop -> message_delta -> message_stop.
	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-cache")
	c.Header("Connection", "keep-alive")
	flusher, _ := c.Writer.(http.Flusher)

	msgID := "msg_" + uuid.NewString()[:12]
	startedBlock := false
	writeNamedSSE(c, "message_start", gin.H{
		"type": "message_start",
		"message": gin.H{
			"id": msgID, "type": "message", "role": "assistant", "model": req.Model,
			"content": []any{}, "usage": gin.H{"input_tokens": 0, "output_tokens": 0},
		},
	})
	if flusher != nil {
		flusher.Flush()
	}

	resp, _, err := h.Service.StreamChat(c.Request.Context(), meta, req, func(ch model.CanonicalStreamChunk) error {
		if ch.TextDelta == "" {
			return nil
		}
		if !startedBlock {
			startedBlock = true
			writeNamedSSE(c, "content_block_start", gin.H{
				"type": "content_block_start", "index": 0,
				"content_block": gin.H{"type": "text", "text": ""},
			})
		}
		writeNamedSSE(c, "content_block_delta", gin.H{
			"type": "content_block_delta", "index": 0,
			"delta": gin.H{"type": "text_delta", "text": ch.TextDelta},
		})
		if flusher != nil {
			flusher.Flush()
		}
		return nil
	})
	if err != nil {
		writeNamedSSE(c, "error", gin.H{"type": "error", "error": gin.H{"type": "api_error", "message": err.Error()}})
		if flusher != nil {
			flusher.Flush()
		}
		return
	}
	if startedBlock {
		writeNamedSSE(c, "content_block_stop", gin.H{"type": "content_block_stop", "index": 0})
	}
	writeNamedSSE(c, "message_delta", gin.H{
		"type":  "message_delta",
		"delta": gin.H{"stop_reason": "end_turn"},
		"usage": gin.H{"output_tokens": resp.Usage.OutputTokens},
	})
	writeNamedSSE(c, "message_stop", gin.H{"type": "message_stop"})
	if flusher != nil {
		flusher.Flush()
	}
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
	var body struct {
		Model       string          `json:"model"`
		Input       json.RawMessage `json:"input"`
		Dimensions  *int            `json:"dimensions"`
		Instruction string          `json:"instruction"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		writeError(c, fmt.Errorf("%w: %v", model.ErrInvalid, err))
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

func formatOpenAIChatResponse(resp model.CanonicalChatResponse) gin.H {
	msg := gin.H{"role": "assistant", "content": resp.Content}
	if resp.ReasoningContent != "" {
		msg["reasoning_content"] = resp.ReasoningContent
	}
	if len(resp.ToolCalls) > 0 {
		msg["tool_calls"] = resp.ToolCalls
	}
	return gin.H{
		"id":      resp.ID,
		"object":  "chat.completion",
		"created": time.Now().Unix(),
		"model":   resp.Model,
		"choices": []gin.H{{
			"index":         0,
			"message":       msg,
			"finish_reason": resp.FinishReason,
		}},
		"usage": formatOpenAIUsage(resp.Usage),
	}
}

func formatOpenAIUsage(u model.Usage) gin.H {
	out := gin.H{
		"prompt_tokens":     u.InputTokens,
		"completion_tokens": u.OutputTokens,
		"total_tokens":      u.TotalTokens,
	}
	if u.CachedInputTokens > 0 {
		out["prompt_tokens_details"] = gin.H{"cached_tokens": u.CachedInputTokens}
	}
	if u.ReasoningTokens > 0 {
		out["completion_tokens_details"] = gin.H{"reasoning_tokens": u.ReasoningTokens}
	}
	return out
}

func writeSSEJSON(c *gin.Context, payload any) {
	b, _ := json.Marshal(payload)
	_, _ = c.Writer.Write([]byte("data: "))
	_, _ = c.Writer.Write(b)
	_, _ = c.Writer.Write([]byte("\n\n"))
}

func writeNamedSSE(c *gin.Context, event string, payload any) {
	b, _ := json.Marshal(payload)
	_, _ = c.Writer.Write([]byte("event: " + event + "\ndata: "))
	_, _ = c.Writer.Write(b)
	_, _ = c.Writer.Write([]byte("\n\n"))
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
