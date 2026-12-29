package http

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	gwdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// DispatchControlPlane provides Go-owned model catalog resolution, credential unsealing,
// wallet credit freezing, and idempotent settlement to the Agent AI Runtime Gateway over HTTP.
type DispatchControlPlane interface {
	ResolveDispatchPlan(ctx context.Context, req *contract.ResolveDispatchPlanRequest) (*contract.ResolveDispatchPlanResponse, error)
	SettleDispatch(ctx context.Context, req *contract.SettleDispatchRequest) (*contract.SettleDispatchResponse, error)
}

// CatalogSkillStore provides published project skills for Agent's dynamic skill registry.
type CatalogSkillStore interface {
	ListPublishedCatalogSkills(ctx context.Context, projectID uuid.UUID, entry string) ([]domain.PublishedSkillRecord, error)
}

// DirectCreationExecutor runs the Agent-delegated direct creation callback against Go authority.
type DirectCreationExecutor func(context.Context, *contract.DirectCreationRequest) (*contract.DirectCreationResponse, error)

// WithDispatchControlPlane attaches the Go AI Gateway control plane to the internal HTTP boundary.
func (h *BusinessHandler) WithDispatchControlPlane(control DispatchControlPlane) *BusinessHandler {
	h.dispatch = control
	return h
}

// WithCatalogSkills attaches the published skill catalog reader for Agent dynamic skill loading.
func (h *BusinessHandler) WithCatalogSkills(store CatalogSkillStore) *BusinessHandler {
	h.catalogSkills = store
	return h
}

// WithDirectCreation attaches the ordinary creation callback for Agent.
func (h *BusinessHandler) WithDirectCreation(exec DirectCreationExecutor) *BusinessHandler {
	h.directCreation = exec
	return h
}

// WithGatewayCredential limits the standalone Gateway token to dispatch
// operations. The Agent token remains scoped to conversational callbacks.
func (h *BusinessHandler) WithGatewayCredential(token string) *BusinessHandler {
	h.gatewayToken = token
	return h
}

func (h *BusinessHandler) registerGatewayBusiness(g *gin.RouterGroup) {
	g.GET("/gateway/v2/readiness", func(c *gin.Context) {
		_, ok := h.dispatch.(attemptAuthorizer)
		if !ok {
			httpapi.WriteProblem(c, http.StatusServiceUnavailable, "gateway_control_plane_unavailable", nil)
			return
		}
		c.JSON(http.StatusOK, gin.H{"ready": true, "protocol_version": 2})
	})
	g.POST("/gateway/v2/attempts", h.authorizeAttempt)
	g.POST("/gateway/dispatch-plans", h.resolveDispatchPlan)
	g.POST("/gateway/settlements", h.settleDispatch)
}

type attemptAuthorizer interface {
	AuthorizeAttempt(context.Context, *contract.AuthorizeAttemptRequest) (*contract.AuthorizeAttemptResponse, error)
}

func (h *BusinessHandler) authorizeAttempt(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	control, ok := h.dispatch.(attemptAuthorizer)
	if !ok {
		httpapi.WriteProblem(c, http.StatusServiceUnavailable, "gateway_control_plane_unavailable", nil)
		return
	}
	var req contract.AuthorizeAttemptRequest
	if !httpapi.Decode(c, &req) {
		return
	}
	resp, err := control.AuthorizeAttempt(c.Request.Context(), &req)
	if err != nil {
		writeGatewayControlError(c, err)
		return
	}
	c.JSON(http.StatusOK, resp)
}

func (h *BusinessHandler) resolveDispatchPlan(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	if h.dispatch == nil {
		httpapi.WriteProblem(c, http.StatusServiceUnavailable, "gateway_control_plane_unavailable", nil)
		return
	}
	var req contract.ResolveDispatchPlanRequest
	if !httpapi.Decode(c, &req) {
		return
	}
	resp, err := h.dispatch.ResolveDispatchPlan(c.Request.Context(), &req)
	if err != nil {
		writeGatewayControlError(c, err)
		return
	}
	c.JSON(http.StatusOK, resp)
}

func (h *BusinessHandler) settleDispatch(c *gin.Context) {
	if h.dispatch == nil {
		httpapi.WriteProblem(c, http.StatusServiceUnavailable, "gateway_control_plane_unavailable", nil)
		return
	}
	var req contract.SettleDispatchRequest
	if !httpapi.Decode(c, &req) {
		return
	}
	resp, err := h.dispatch.SettleDispatch(c.Request.Context(), &req)
	if err != nil {
		writeGatewayControlError(c, err)
		return
	}
	c.JSON(http.StatusOK, resp)
}

func (h *BusinessHandler) listCatalogSkills(c *gin.Context) {
	if h.catalogSkills == nil {
		httpapi.WriteProblem(c, http.StatusServiceUnavailable, "skill_catalog_unavailable", nil)
		return
	}
	var projectID uuid.UUID
	if raw := strings.TrimSpace(c.Query("project_id")); raw != "" {
		parsed, err := uuid.Parse(raw)
		if err != nil {
			httpapi.WriteProblem(c, http.StatusBadRequest, "invalid_project_id", nil)
			return
		}
		projectID = parsed
	}
	records, err := h.catalogSkills.ListPublishedCatalogSkills(c.Request.Context(), projectID, strings.TrimSpace(c.Query("entry")))
	if err != nil {
		send(c, nil, err)
		return
	}
	out := make([]contract.ProjectSkillEntry, 0, len(records))
	for _, rec := range records {
		if !rec.Enabled {
			out = append(out, contract.ProjectSkillEntry{Name: rec.Name})
			continue
		}
		title := rec.Name
		if len(rec.MetadataJSON) > 0 {
			var meta struct {
				Title string `json:"title"`
			}
			if json.Unmarshal(rec.MetadataJSON, &meta) == nil && strings.TrimSpace(meta.Title) != "" {
				title = strings.TrimSpace(meta.Title)
			}
		}
		out = append(out, contract.ProjectSkillEntry{
			SkillID:      rec.SkillID.String(),
			Name:         rec.Name,
			Title:        title,
			Description:  rec.Description,
			Version:      rec.Version,
			ResourceHash: rec.ResourceHash,
			SourceKind:   rec.SourceKind,
			Enabled:      rec.Enabled,
			MetadataJSON: rec.MetadataJSON,
			Body:         rec.Body,
			Resources:    rec.Resources,
		})
	}
	c.JSON(http.StatusOK, contract.ListProjectSkillsResponse{Skills: out})
}

func (h *BusinessHandler) executeDirectCreation(c *gin.Context) {
	if h.directCreation == nil {
		httpapi.WriteProblem(c, http.StatusServiceUnavailable, "direct_creation_unavailable", nil)
		return
	}
	var req contract.DirectCreationRequest
	if !httpapi.Decode(c, &req) {
		return
	}
	resp, err := h.directCreation(c.Request.Context(), &req)
	if err != nil {
		httpapi.WriteProblem(c, http.StatusInternalServerError, "direct_creation_failed", nil)
		return
	}
	c.JSON(http.StatusOK, resp)
}

func writeGatewayControlError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, gwdomain.ErrInvalid):
		httpapi.WriteProblem(c, http.StatusBadRequest, "invalid_gateway_request", nil)
	case errors.Is(err, gwdomain.ErrForbidden):
		httpapi.WriteProblem(c, http.StatusForbidden, "gateway_forbidden", nil)
	case errors.Is(err, gwdomain.ErrConflict):
		httpapi.WriteProblem(c, http.StatusConflict, "gateway_conflict", nil)
	case errors.Is(err, gwdomain.ErrFunds), errors.Is(err, gwdomain.ErrBudget):
		httpapi.WriteProblem(c, http.StatusPaymentRequired, "insufficient_funds", nil)
	case errors.Is(err, gwdomain.ErrUnavailable):
		httpapi.WriteProblem(c, http.StatusServiceUnavailable, "gateway_unavailable", nil)
	case errors.Is(err, gwdomain.ErrUnknown):
		httpapi.WriteProblem(c, http.StatusConflict, "gateway_outcome_unknown", nil)
	default:
		httpapi.WriteProblem(c, http.StatusInternalServerError, "gateway_internal_error", nil)
	}
}
