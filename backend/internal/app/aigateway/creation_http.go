package aigateway

import (
	"errors"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// canvasOperationNodes resolves node bindings after project and canvas authorization.
// @Summary 画布节点的最近生成任务
// @Tags operations
// @ID listCanvasOperationNodes
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param canvas_id query string true "画布 UUID"
// @Param node_id query string false "仅读取该节点"
// @Param cursor query string false "按节点分页的画布游标"
// @Success 200 {object} CanvasOperationPage
// @Failure 403 {object} httpapi.Problem
// @Failure 422 {object} httpapi.Problem
// @Failure 503 {object} httpapi.Problem
// @Router /api/projects/{pid}/operations/canvas-nodes [get]
func (c Creation) canvasOperationNodes(ctx *gin.Context) {
	p, ok := httpapi.PathUUID(ctx, "pid")
	if !ok {
		return
	}
	canvas, err := uuid.Parse(ctx.Query("canvas_id"))
	if err != nil {
		creationProblem(ctx, domain.ErrInvalid)
		return
	}
	var node uuid.UUID
	if ctx.Request.URL.Query().Has("node_id") {
		node, err = uuid.Parse(ctx.Query("node_id"))
		if err != nil || node == uuid.Nil {
			creationProblem(ctx, domain.ErrInvalid)
			return
		}
	}
	page, err := c.canvasBindingsPage(ctx.Request.Context(), identityhttp.Principal(ctx), p, canvas, node, ctx.Query("cursor"))
	if err != nil {
		creationProblem(ctx, err)
		return
	}
	ctx.Header("Cache-Control", "private, no-store")
	ctx.JSON(200, page)
}

// RegisterCreation replaces the workbench's old quote/confirmation/query boundary.
func (c Creation) RegisterCreation(g *gin.RouterGroup) {
	g.GET("/operations/:id/text", c.downloadText)
	g.GET("/projects/:pid/operations/canvas-nodes", c.canvasOperationNodes)
	g.POST("/projects/:pid/free-operations", func(ctx *gin.Context) {
		p, ok := httpapi.PathUUID(ctx, "pid")
		if !ok {
			return
		}
		var in operationhttp.QuoteItemRequest
		if !httpapi.Decode(ctx, &in) {
			return
		}
		c.directQuote(ctx, p, contract.DirectCreationAction_DIRECT_CREATION_ACTION_QUOTE, []operationhttp.QuoteItemRequest{in})
	})
	g.POST("/operations/:id/confirm", func(ctx *gin.Context) {
		id, ok := httpapi.PathUUID(ctx, "id")
		if !ok {
			return
		}
		var in struct {
			ProjectID uuid.UUID `json:"project_id"`
		}
		if !httpapi.Decode(ctx, &in) {
			return
		}
		c.admitDirect(ctx, in.ProjectID, &contract.DirectCreationRequest{
			Action: contract.DirectCreationAction_DIRECT_CREATION_ACTION_CONFIRM, OperationId: id.String(),
		})
	})
	g.GET("/operations/:id", func(ctx *gin.Context) {
		id, ok := httpapi.PathUUID(ctx, "id")
		if !ok {
			return
		}
		p, err := uuid.Parse(ctx.Query("project_id"))
		if err != nil {
			creationProblem(ctx, domain.ErrInvalid)
			return
		}
		out, err := c.Task(ctx.Request.Context(), identityhttp.Principal(ctx), p, id)
		if err != nil {
			creationProblem(ctx, err)
			return
		}
		ctx.Header("Cache-Control", "no-store")
		ctx.JSON(200, out)
	})
	events := new(pg.StudioEvents)
	g.GET("/projects/:pid/operations", func(ctx *gin.Context) {
		p, ok := httpapi.PathUUID(ctx, "pid")
		if !ok {
			return
		}
		ctx.Header("Vary", "Accept")
		if ctx.GetHeader("Accept") == "text/event-stream" {
			c.streamStudio(ctx, p, events)
			return
		}
		var canvas uuid.UUID
		if ctx.Request.URL.Query().Has("canvas_id") {
			var err error
			canvas, err = uuid.Parse(ctx.Query("canvas_id"))
			if err != nil || canvas == uuid.Nil {
				creationProblem(ctx, domain.ErrInvalid)
				return
			}
		}
		limit, err := strconv.Atoi(ctx.DefaultQuery("limit", "100"))
		if err != nil {
			creationProblem(ctx, domain.ErrInvalid)
			return
		}
		page, err := c.taskPage(ctx.Request.Context(), identityhttp.Principal(ctx), p, canvas, limit, ctx.Query("cursor"))
		if err != nil {
			creationProblem(ctx, err)
			return
		}
		ctx.Header("Cache-Control", "private, no-store")
		ctx.JSON(200, page)
	})
	g.POST("/projects/:pid/generation-estimate", func(ctx *gin.Context) {
		p, ok := httpapi.PathUUID(ctx, "pid")
		if !ok {
			return
		}
		var in struct {
			Draft promptdomain.Draft `json:"draft"`
			Force bool               `json:"force_regenerate"`
		}
		if !httpapi.Decode(ctx, &in) {
			return
		}
		out, err := c.Estimate(ctx.Request.Context(), identityhttp.Principal(ctx), p, in.Draft)
		if err != nil {
			creationProblem(ctx, err)
			return
		}
		ctx.JSON(200, out)
	})
	for _, action := range []string{"cancel", "recover"} {
		g.POST("/operations/:id/"+action, func(ctx *gin.Context) {
			id, ok := httpapi.PathUUID(ctx, "id")
			if !ok {
				return
			}
			var in struct {
				ProjectID uuid.UUID `json:"project_id"`
			}
			if !httpapi.Decode(ctx, &in) {
				return
			}
			out, err := c.Control(ctx.Request.Context(), identityhttp.Principal(ctx), in.ProjectID, id, "operation", action, ctx.GetHeader("Idempotency-Key"))
			if err != nil {
				creationProblem(ctx, err)
				return
			}
			ctx.JSON(202, out)
		})
	}
	c.registerBatches(g)
	operationhttp.NewSubmissionHandler(c).Register(g)
}

// WriteCreationProblem writes the public error response for a creation command.
func WriteCreationProblem(c *gin.Context, err error) {
	creationProblem(c, err)
}

func creationProblem(c *gin.Context, err error) {
	status, code := creationProblemCode(err)
	httpapi.WriteProblem(c, status, code, nil)
}

func creationProblemCode(err error) (int, string) {
	status, code := 503, "dependency_unavailable"
	switch {
	case errors.Is(err, domain.ErrInvalid), errors.Is(err, promptdomain.ErrInvalidDraft):
		status, code = 422, "invalid_request"
	case errors.Is(err, domain.ErrForbidden):
		status, code = 403, "forbidden"
	case errors.Is(err, domain.ErrConflict):
		status, code = 409, "state_conflict"
	case errors.Is(err, domain.ErrFunds):
		status, code = 409, "credits_insufficient"
	case errors.Is(err, domain.ErrMemberPaused):
		status, code = 409, "member_spending_paused"
	case errors.Is(err, domain.ErrMemberLimit):
		status, code = 409, "member_limit_exceeded"
	case errors.Is(err, domain.ErrBudget):
		status, code = 409, "budget_insufficient"
	case errors.Is(err, domain.ErrUnavailable):
		status, code = 409, "model_unavailable"
	case errors.Is(err, domain.ErrUnknown):
		status, code = 409, "consumption_pending"
	case errors.Is(err, promptdomain.ErrInputStale), errors.Is(err, operation.ErrQuoteSourceStale):
		status, code = 409, "canvas_revision_conflict"
	case errors.Is(err, operation.ErrQuoteStale):
		status, code = 409, "quote_stale"
	case errors.Is(err, operation.ErrSubmissionUnresolved):
		status, code = 409, "submission_unresolved"
	case errors.Is(err, operation.ErrSubmissionEpoch):
		status, code = 409, "submission_epoch_conflict"
	case errors.Is(err, operation.ErrSubmissionAccepted):
		status, code = 409, "submission_already_accepted"
	}
	return status, code
}
