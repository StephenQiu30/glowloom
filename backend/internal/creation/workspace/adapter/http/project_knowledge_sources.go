package http

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// @Summary 查看项目显式纳入的文本资料
// @Tags projectKnowledge
// @ID listProjectKnowledgeSources
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param cursor query string false "上一页的 next_cursor"
// @Param limit query int false "每页条数" minimum(1) maximum(100) default(20)
// @Param kind query string false "来源类型" Enums(project_text)
// @Param status query string false "来源状态" Enums(queued, indexing, ready, failed, published, withdrawn)
// @Param view query string false "维护视图显示处理失败原因，需要编辑权限" Enums(maintenance)
// @Success 200 {object} evidence.TextPage
// @Failure 403,404,409,422,503 {object} httpapi.Problem
// @Router /api/projects/{pid}/knowledge/sources [get]
func (h projectKnowledgeHandler) listSources(c *gin.Context) {
	project, ok := httpapi.PathUUID(c, "pid")
	if !ok {
		return
	}
	query := c.Request.URL.Query()
	filter := evidence.TextFilter{Status: query.Get("status"), Limit: 20}
	if !httpapi.SingleValueQuery(query, "cursor", "limit", "kind", "status", "view") ||
		(query.Has("kind") && query.Get("kind") != "project_text") ||
		(query.Has("view") && query.Get("view") != "maintenance") ||
		(query.Has("status") && filter.Status == "") {
		httpapi.WriteProblem(c, http.StatusUnprocessableEntity, "invalid_request", nil)
		return
	}
	if query.Has("limit") {
		limit, err := strconv.Atoi(query.Get("limit"))
		if err != nil || limit < 1 || limit > 100 {
			httpapi.WriteProblem(c, http.StatusUnprocessableEntity, "invalid_request", nil)
			return
		}
		filter.Limit = limit
	}
	if query.Has("cursor") {
		cursor, err := uuid.Parse(query.Get("cursor"))
		if err != nil || cursor == uuid.Nil {
			httpapi.WriteProblem(c, http.StatusUnprocessableEntity, "invalid_request", nil)
			return
		}
		filter.After = cursor
	}
	page, err := h.service.ListTextSources(c.Request.Context(), identityhttp.Principal(c), project, filter, query.Has("view"))
	writeKnowledgeResult(c, page, err)
}

func sourceRequest(c *gin.Context) (project, key uuid.UUID, ok bool) {
	project, ok = httpapi.PathUUID(c, "pid")
	if !ok {
		return
	}
	key, err := uuid.Parse(c.GetHeader("Idempotency-Key"))
	if err != nil || key == uuid.Nil {
		httpapi.WriteProblem(c, http.StatusUnprocessableEntity, "invalid_idempotency_key", nil)
		return project, uuid.Nil, false
	}
	if c.Request.URL.RawQuery != "" {
		httpapi.WriteProblem(c, http.StatusUnprocessableEntity, "invalid_request", nil)
		return project, key, false
	}
	return project, key, true
}

// @Summary 登记项目文本资产的指定修订
// @Tags projectKnowledge
// @ID registerProjectKnowledgeSource
// @Accept json
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param Idempotency-Key header string true "请求 UUID"
// @Param body body evidence.RegisterText true "项目资产与源修订"
// @Success 200 {object} evidence.TextSource
// @Failure 403,404,409,422,503 {object} httpapi.Problem
// @Router /api/projects/{pid}/knowledge/sources [post]
func (h projectKnowledgeHandler) registerSource(c *gin.Context) {
	var in evidence.RegisterText
	project, key, ok := sourceRequest(c)
	if !ok || !httpapi.Decode(c, &in) {
		return
	}
	result, err := h.service.RegisterTextSource(c.Request.Context(), identityhttp.Principal(c), project, key, in)
	writeKnowledgeResult(c, result, err)
}

// ProjectKnowledgeCandidateChange identifies the exact candidate an editor reviewed.
type ProjectKnowledgeCandidateChange struct {
	VersionID        uuid.UUID `json:"version_id" binding:"required"`
	ExpectedRevision int64     `json:"expected_revision" binding:"required"`
}

// ProjectKnowledgeWithdrawal withdraws the current source at the given revision.
type ProjectKnowledgeWithdrawal struct {
	ExpectedRevision int64 `json:"expected_revision" binding:"required"`
}

// @Summary 重试项目资料候选版本的处理
// @Tags projectKnowledge
// @ID retryProjectKnowledgeSource
// @Accept json
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param id path string true "资料 UUID"
// @Param Idempotency-Key header string true "请求 UUID"
// @Param body body ProjectKnowledgeCandidateChange true "候选版本及预期修订"
// @Success 200 {object} evidence.TextSource
// @Failure 403,404,409,422,503 {object} httpapi.Problem
// @Router /api/projects/{pid}/knowledge/sources/{id}/retry [post]
func (h projectKnowledgeHandler) retrySource(c *gin.Context) {
	h.changeSource(c, "retry")
}

// @Summary 将已就绪的资料版本发布至项目知识库
// @Tags projectKnowledge
// @ID publishProjectKnowledgeSource
// @Accept json
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param id path string true "资料 UUID"
// @Param Idempotency-Key header string true "请求 UUID"
// @Param body body ProjectKnowledgeCandidateChange true "候选版本及预期修订"
// @Success 200 {object} evidence.TextSource
// @Failure 403,404,409,422,503 {object} httpapi.Problem
// @Router /api/projects/{pid}/knowledge/sources/{id}/publish [post]
func (h projectKnowledgeHandler) publishSource(c *gin.Context) {
	h.changeSource(c, "publish")
}

// @Summary 撤回项目资料和已发布引用
// @Tags projectKnowledge
// @ID withdrawProjectKnowledgeSource
// @Accept json
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param id path string true "资料 UUID"
// @Param Idempotency-Key header string true "请求 UUID"
// @Param body body ProjectKnowledgeWithdrawal true "预期修订"
// @Success 200 {object} evidence.TextSource
// @Failure 403,404,409,422,503 {object} httpapi.Problem
// @Router /api/projects/{pid}/knowledge/sources/{id}/withdraw [post]
func (h projectKnowledgeHandler) withdrawSource(c *gin.Context) {
	h.changeSource(c, "withdraw")
}

func (h projectKnowledgeHandler) changeSource(c *gin.Context, action string) {
	id, ok := httpapi.PathUUID(c, "id")
	if !ok {
		return
	}
	project, key, ok := sourceRequest(c)
	if !ok {
		return
	}
	var in evidence.TextTransition
	if action == "withdraw" {
		var body ProjectKnowledgeWithdrawal
		if !httpapi.Decode(c, &body) {
			return
		}
		in.ExpectedRevision = body.ExpectedRevision
	} else {
		var body ProjectKnowledgeCandidateChange
		if !httpapi.Decode(c, &body) {
			return
		}
		in = evidence.TextTransition(body)
	}
	result, err := h.service.ChangeTextSource(c.Request.Context(), identityhttp.Principal(c), project, key, id, action, in)
	writeKnowledgeResult(c, result, err)
}
