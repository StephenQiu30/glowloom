package http

import (
	"context"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

type projectKnowledgeService interface {
	Search(context.Context, identity.Principal, uuid.UUID, evidence.Query) (evidence.Result, error)
	ResolveCitation(context.Context, identity.Principal, uuid.UUID, evidence.Reference) (evidence.Result, error)
	ListTextSources(context.Context, identity.Principal, uuid.UUID, evidence.TextFilter, bool) (evidence.TextPage, error)
	RegisterTextSource(context.Context, identity.Principal, uuid.UUID, uuid.UUID, evidence.RegisterText) (evidence.TextSource, error)
	ChangeTextSource(context.Context, identity.Principal, uuid.UUID, uuid.UUID, uuid.UUID, string, evidence.TextTransition) (evidence.TextSource, error)
}

// RegisterProjectKnowledge exposes project sources, search and pinned citation resolution.
func RegisterProjectKnowledge(api *gin.RouterGroup, service projectKnowledgeService) {
	h := projectKnowledgeHandler{service: service}
	api.POST("/projects/:pid/knowledge/search", h.search)
	api.POST("/projects/:pid/knowledge/resolve-citation", h.resolveCitation)
	sources := api.Group("/projects/:pid/knowledge/sources")
	sources.Use(func(c *gin.Context) { c.Header("Cache-Control", "private, no-store") })
	sources.GET("", h.listSources)
	sources.POST("", h.registerSource)
	sources.POST("/:id/retry", h.retrySource)
	sources.POST("/:id/publish", h.publishSource)
	sources.POST("/:id/withdraw", h.withdrawSource)
}

type projectKnowledgeHandler struct{ service projectKnowledgeService }

// @Summary 在当前项目按编号、名称或原文搜索证据
// @Tags projectKnowledge
// @ID searchProjectKnowledge
// @Accept json
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param Idempotency-Key header string true "请求 UUID"
// @Param body body evidence.Query true "项目查询"
// @Success 200 {object} evidence.Result
// @Failure 404,422,503 {object} httpapi.Problem
// @Router /api/projects/{pid}/knowledge/search [post]
func (h projectKnowledgeHandler) search(c *gin.Context) {
	project, ok := httpapi.PathUUID(c, "pid")
	var q evidence.Query
	if !ok || !httpapi.Decode(c, &q) {
		return
	}
	result, err := h.service.Search(c.Request.Context(), identityhttp.Principal(c), project, q)
	writeKnowledgeResult(c, result, err)
}

// ProjectEvidenceCitation requires the version returned by the original search.
type ProjectEvidenceCitation struct {
	Kind    string    `json:"kind" binding:"required"`
	ID      uuid.UUID `json:"id" binding:"required"`
	Part    int       `json:"part,omitempty"`
	Version string    `json:"version" binding:"required"`
}

// @Summary 打开当前仍可读取的同版证据
// @Tags projectKnowledge
// @ID resolveProjectCitation
// @Accept json
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param Idempotency-Key header string true "请求 UUID"
// @Param body body ProjectEvidenceCitation true "搜索命中的版本化引用"
// @Success 200 {object} evidence.Result
// @Failure 404,422,503 {object} httpapi.Problem
// @Router /api/projects/{pid}/knowledge/resolve-citation [post]
func (h projectKnowledgeHandler) resolveCitation(c *gin.Context) {
	project, ok := httpapi.PathUUID(c, "pid")
	var in ProjectEvidenceCitation
	if !ok || !httpapi.Decode(c, &in) {
		return
	}
	ref := evidence.Reference{Kind: in.Kind, ID: in.ID, Part: in.Part, Version: in.Version}
	result, err := h.service.ResolveCitation(c.Request.Context(), identityhttp.Principal(c), project, ref)
	writeKnowledgeResult(c, result, err)
}

func writeKnowledgeResult(c *gin.Context, result any, err error) {
	switch {
	case errors.Is(err, evidence.ErrInvalid):
		httpapi.WriteProblem(c, http.StatusUnprocessableEntity, "invalid_request", nil)
		return
	case errors.Is(err, evidence.ErrSourceMissing):
		httpapi.WriteProblem(c, http.StatusNotFound, "not_found", nil)
		return
	case errors.Is(err, evidence.ErrSourceConflict):
		httpapi.WriteProblem(c, http.StatusConflict, "source_conflict", nil)
		return
	case err != nil:
		writeLifecycleError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	c.JSON(http.StatusOK, result)
}
