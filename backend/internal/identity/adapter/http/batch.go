package http

import (
	"github.com/gin-gonic/gin"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// BatchRequest carries the targets of a governance operation.
type BatchRequest struct {
	Action   string                    `json:"action"`
	Reason   string                    `json:"reason"`
	Password string                    `json:"password"`
	Targets  []application.BatchTarget `json:"targets"`
}

type accountBatchHandler struct {
	*GovernanceHandler
	auth      *EmailAuthHandler
	directory *PlatformDirectoryHandler
}

// RegisterBatch registers batch routes with their access controls.
func (h *GovernanceHandler) RegisterBatch(g *gin.RouterGroup, auth *EmailAuthHandler, directory *PlatformDirectoryHandler) {
	batch := accountBatchHandler{h, auth, directory}
	g.POST("/platform/users/batch", batch.executeUserBatch)
	g.POST("/platform/users/batch-receipts", batch.checkUserBatchReceipts)
}

// A committed write must not be reported as failed if the cursor expired.
func (h *accountBatchHandler) respond(c *gin.Context) {
	if c.Request.URL.RawQuery != "" {
		if filter, err := parseDirectoryFilter(c.Request.URL.RawQuery); err == nil {
			if out, err := h.directory.page(c, filter); err == nil {
				c.JSON(200, out)
				return
			}
		}
	}
	c.Status(204)
}

// @Summary executeUserBatch
// @Tags identity
// @ID executeUserBatch
// @Accept json
// @Param request body BatchRequest true "Versioned targets"
// @Success 200 {object} PlatformUserPageView
// @Success 204
// @Router /api/platform/users/batch [post]
func (h *accountBatchHandler) executeUserBatch(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	var in BatchRequest
	if !httpapi.Decode(c, &in) {
		return
	}
	switch in.Action {
	case "enable", "revoke_sessions":
		if !h.auth.VerifyPassword(c, in.Password) {
			return
		}
	case "disable", "delete":
	default:
		governanceProblem(c, application.ErrInvalidGovernance)
		return
	}
	if err := h.service.ExecuteUserBatch(c.Request.Context(), Principal(c), in.Targets, in.Reason, in.Action); err != nil {
		governanceProblem(c, err)
		return
	}
	h.respond(c)
}

// @Summary checkUserBatchReceipts
// @Tags identity
// @ID checkUserBatchReceipts
// @Accept json
// @Param request body BatchRequest true "Versioned targets"
// @Success 200 {object} PlatformUserPageView
// @Success 204
// @Router /api/platform/users/batch-receipts [post]
func (h *accountBatchHandler) checkUserBatchReceipts(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	var in BatchRequest
	if !httpapi.Decode(c, &in) {
		return
	}
	if err := h.service.CheckBatchReceipts(c.Request.Context(), Principal(c), in.Targets, in.Action); err != nil {
		governanceProblem(c, err)
		return
	}
	h.respond(c)
}
