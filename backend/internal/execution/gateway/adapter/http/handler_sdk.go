package http

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func (h *Handler) integration(c *gin.Context) {
	token := strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer ")
	if token == "" {
		token = c.GetHeader("X-Api-Key")
	}
	grant, err := pg.ResolveGrant(c.Request.Context(), h.db, token)
	if err != nil {
		c.Header("x-should-retry", "false")
		c.JSON(401, gin.H{"type": "error", "code": "integration_grant_invalid", "error": gin.H{"type": "authentication_error", "message": "integration_grant_invalid"}})
		c.Abort()
		return
	}
	c.Set("ai_grant", grant)
	c.Next()
}

type sseSettlementWriter struct {
	c         *gin.Context
	requestID string
	wrote     bool
	forwarded bool
}

func (w *sseSettlementWriter) emit(raw json.RawMessage) error {
	var event provider.Event
	if json.Unmarshal(raw, &event) != nil {
		return domain.ErrUnknown
	}
	if !w.wrote {
		w.c.Header("Content-Type", "text/event-stream")
		w.c.Header("Cache-Control", "no-store")
		w.c.Header("X-Accel-Buffering", "no")
		w.c.Header("X-Glowloom-Request-Id", w.requestID)
		w.wrote = true
	}
	if event.Event != "" {
		if _, err := fmt.Fprintf(w.c.Writer, "event: %s\n", event.Event); err != nil {
			return err
		}
	}
	if _, err := fmt.Fprintf(w.c.Writer, "data: %s\n\n", event.Data); err != nil {
		return err
	}
	w.c.Writer.Flush()
	return w.c.Request.Context().Err()
}

func (w *sseSettlementWriter) emitUnknownError() {
	_ = w.emit(json.RawMessage(`{"event":"error","data":"{\"type\":\"error\",\"error\":{\"type\":\"ai_result_unknown\",\"message\":\"query the original request\"}}"}`))
}

func (h *Handler) native(protocol string, quoteOnly bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.GetHeader("Anthropic-Beta") != "" || c.GetHeader("OpenAI-Beta") != "" {
			problem(c, domain.ErrInvalid)
			return
		}
		grant, ok := c.MustGet("ai_grant").(pg.Integration)
		if !ok {
			problem(c, domain.ErrForbidden)
			return
		}
		raw, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20))
		if err != nil {
			problem(c, domain.ErrInvalid)
			return
		}
		var envelope struct {
			Model string `json:"model"`
		}
		if json.Unmarshal(raw, &envelope) != nil {
			problem(c, domain.ErrInvalid)
			return
		}
		store := h.store(grant.Actor).WithGrant(grant.ID)
		if grant.GroupCode != "" && grant.GroupCode != envelope.Model || grant.ModelID != uuid.Nil && strings.HasPrefix(envelope.Model, "group/") {
			problem(c, domain.ErrForbidden)
			return
		}
		alias := ""
		if protocol == "chat" && strings.HasPrefix(envelope.Model, "group/") {
			alias = envelope.Model
			envelope.Model, err = store.ResolveGroup(c.Request.Context(), grant, c.GetHeader("Idempotency-Key"), alias)
			if err != nil {
				problem(c, err)
				return
			}
			var fields map[string]json.RawMessage
			if json.Unmarshal(raw, &fields) != nil {
				problem(c, domain.ErrInvalid)
				return
			}
			fields["model"], _ = json.Marshal(envelope.Model)
			raw, _ = json.Marshal(fields)
		}
		model, err := store.CallModel(c.Request.Context(), grant.Scope, grant.ID, c.GetHeader("Idempotency-Key"), "sdk", envelope.Model, protocol)
		if err != nil {
			problem(c, err)
			return
		}
		if grant.ModelID != uuid.Nil && (model.Release == nil || model.ID != grant.ModelID) {
			problem(c, domain.ErrForbidden)
			return
		}
		call, err := application.Prepare(model, grant.Actor.ID, grant.Scope, grant.Project, grant.ID, c.GetHeader("Idempotency-Key"), "sdk", raw)
		if err != nil {
			problem(c, err)
			return
		}
		call.BindRoutingGroup(alias)
		call.ID = uuid.NewSHA1(grant.ID, []byte("sdk/"+call.Key))
		if quoteOnly {
			if model.Release == nil {
				problem(c, domain.ErrUnavailable)
				return
			}
			quote, err := store.Quote(c.Request.Context(), call)
			if err != nil {
				problem(c, err)
				return
			}
			if quote.Call.Model.Release == nil || quote.Call.Model.Release.ID != model.Release.ID || !quote.Expires.After(time.Now()) {
				problem(c, domain.ErrConflict)
				return
			}
			terms := quote.Call.TextQuote
			c.JSON(http.StatusOK, ChatQuote{
				OperationID:     quote.ID,
				ReleaseID:       model.Release.ID,
				MaxCredits:      quote.Credits,
				EstimatedMicros: terms.EstimatedMicros,
				InputBound:      terms.InputBound,
				OutputLimit:     terms.OutputLimit,
				Expires:         quote.Expires,
			})
			return
		}
		stream := &sseSettlementWriter{c: c, requestID: call.ID.String()}
		record, err := application.New(store, h.provider).Execute(c.Request.Context(), call, func(raw json.RawMessage) error {
			// The terminal marker is proof of settlement. It is replayed below
			// only after the receipt and wallet transaction have committed.
			if provider.Terminal(raw) {
				return nil
			}
			stream.forwarded = true
			return stream.emit(raw)
		})
		if err != nil {
			if stream.wrote {
				stream.emitUnknownError()
			} else {
				if record.ID != uuid.Nil {
					c.Header("X-Glowloom-Request-Id", record.ID.String())
				}
				problem(c, err)
			}
			return
		}
		call.ID = record.ID
		stream.requestID = call.ID.String()
		if !stream.wrote && record.ID != uuid.Nil {
			c.Header("X-Glowloom-Request-Id", record.ID.String())
		}
		// Manual reconciliation can resolve the money without recovering
		// the original completion. Never return a synthetic SDK success.
		if record.State != "settled" || record.Receipt == nil || model.Release != nil && record.Receipt.AgentDispatchID == "" {
			if stream.wrote {
				stream.emitUnknownError()
			} else {
				problem(c, domain.ErrUnknown)
			}
			return
		}
		if call.Stream {
			for _, frame := range record.Receipt.Events {
				if !stream.forwarded || provider.Terminal(frame) {
					if err := stream.emit(frame); err != nil {
						return
					}
				}
			}
			return
		}
		c.Data(http.StatusOK, "application/json", record.Receipt.Body)
	}
}

// models godoc
// @Summary 列出统一网关已启用的可用模型
// @Tags ai-gateway
// @ID listAiIntegrationModels
// @Produce json
// @Success 200 {object} map[string]any
// @Router /api/ai/models [get]
func (h *Handler) models(c *gin.Context) {
	grant := c.MustGet("ai_grant").(pg.Integration)
	if grant.GroupCode != "" {
		rows := []gin.H{}
		_, err := h.store(grant.Actor).WithGrant(grant.ID).ResolveGroup(c.Request.Context(), grant, "", grant.GroupCode)
		if err == nil {
			rows = append(rows, gin.H{"id": grant.GroupCode, "object": "model", "owned_by": "glowloom", "protocol": "chat"})
		} else if !errors.Is(err, domain.ErrUnavailable) {
			problem(c, err)
			return
		}
		c.JSON(200, gin.H{"object": "list", "data": rows})
		return
	}
	models, err := h.store(grant.Actor).WithGrant(grant.ID).GrantModels(c.Request.Context(), grant.Scope)
	if err != nil {
		problem(c, err)
		return
	}
	rows := []gin.H{}
	for _, m := range models {
		if grant.ModelID != uuid.Nil && (m.Release == nil || m.ID != grant.ModelID) {
			continue
		}
		row := gin.H{"id": m.Name, "object": "model", "created": 0, "owned_by": "glowloom", "protocol": m.Protocol, "tools": m.Tools, "stream": m.Stream}
		if m.Release != nil {
			prices, offPeak, err := m.Price.TextBandsCNY()
			if err != nil {
				problem(c, err)
				return
			}
			row["sale_cny_per_million"] = prices
			if offPeak != nil {
				row["off_peak_sale_cny_per_million"] = offPeak
				row["schedule"] = m.Price.TextTariff.Schedule
			}
			row["context_window"] = m.Release.ContextTokens
			row["limits"] = m.Release.Limits
			row["input_modalities"] = []string{"text"}
			row["output_modalities"] = []string{"text"}
			row["max_input_tokens"] = m.MaxInput
			row["max_output_tokens"] = m.MaxOutput
		}
		rows = append(rows, row)
	}
	c.JSON(200, gin.H{"object": "list", "data": rows})
}

// chat godoc
// @Summary OpenAI Chat 兼容统一对话接口
// @Tags ai-gateway
// @ID createAiChatCompletion
// @Accept json
// @Produce json
// @Param body body object true "Chat Completions 请求"
// @Success 200 {object} map[string]any
// @Router /api/ai/chat/completions [post]
func (h *Handler) chat(c *gin.Context) { h.native("chat", false)(c) }

// responses godoc
// @Summary OpenAI Responses 兼容统一推理接口
// @Tags ai-gateway
// @ID createAiResponse
// @Accept json
// @Produce json
// @Param body body object true "Responses 请求"
// @Success 200 {object} map[string]any
// @Router /api/ai/responses [post]
func (h *Handler) responses(c *gin.Context) { h.native("responses", false)(c) }

// messages godoc
// @Summary Anthropic Messages 兼容统一推理接口
// @Tags ai-gateway
// @ID createAiMessage
// @Accept json
// @Produce json
// @Param body body object true "Messages 请求"
// @Success 200 {object} map[string]any
// @Router /api/ai/messages [post]
func (h *Handler) messages(c *gin.Context) { h.native("messages", false)(c) }

// WithApprovedSDK requires a durable approval before each released chat send.
func (h *Handler) WithApprovedSDK() *Handler { h.approvedSDK = true; return h }
