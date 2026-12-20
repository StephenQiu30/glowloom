package http

import (
	"context"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

type turnaroundOwner interface {
	BindCharacterImage(context.Context, identity.Principal, uuid.UUID, uuid.UUID, app.BindCharacterImage) (app.TurnaroundResult, error)
	CharacterTurnaround(context.Context, identity.Principal, domain.Authority, uuid.UUID, *app.TurnaroundImage) (app.TurnaroundResult, error)
}

// WithTurnarounds binds creator actions to the character and task owners.
func (h *PublicHandler) WithTurnarounds(owner turnaroundOwner) *PublicHandler {
	h.turnarounds = owner
	return h
}

// BindCharacterImage confirms an existing three-view image.
// @Summary 采用项目已有的角色三视图
// @ID bindCharacterImage
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param cid path string true "角色UUID"
// @Param image body app.BindCharacterImage true "角色和图片版本"
// @Success 200 {object} app.TurnaroundResult
// @Router /api/projects/{pid}/agent/characters/{cid}/turnaround [post]
func (h *PublicHandler) BindCharacterImage(c *gin.Context) {
	scope, ok := h.scope(c, true)
	if !ok {
		return
	}
	id, ok := httpapi.PathUUID(c, "cid")
	if !ok {
		return
	}
	var in app.BindCharacterImage
	if !decodeConversation(c, &in) {
		return
	}
	if h.turnarounds == nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	result, err := h.turnarounds.BindCharacterImage(c.Request.Context(), identityhttp.Principal(c), scope.ProjectID, id, in)
	send(c, result, err)
}

// GetCharacterTurnaround reads the archived candidate.
// @Summary 查看角色三视图原订单与采用记录
// @ID getCharacterTurnaround
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "运行UUID"
// @Param entry_id query string false "批量时指定角色UUID"
// @Success 200 {object} app.TurnaroundResult
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/character-turnaround [get]
func (h *PublicHandler) GetCharacterTurnaround(c *gin.Context) { h.turnaround(c, false) }

// AdoptCharacterTurnaround confirms the archived candidate.
// @Summary 采用已归档的角色三视图
// @ID adoptCharacterTurnaround
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "运行UUID"
// @Param entry_id query string false "批量时指定角色UUID"
// @Accept json
// @Param image body app.TurnaroundImage true "已核对的图片版本"
// @Success 200 {object} app.TurnaroundResult
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/character-turnaround [post]
func (h *PublicHandler) AdoptCharacterTurnaround(c *gin.Context) { h.turnaround(c, true) }

func (h *PublicHandler) turnaround(c *gin.Context, write bool) {
	if _, ok := h.scope(c, write); !ok {
		return
	}
	a, ok := h.authority(c)
	if !ok {
		return
	}
	if h.turnarounds == nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	var entry uuid.UUID
	if value, present := c.GetQuery("entry_id"); present {
		id, err := uuid.Parse(value)
		if err != nil || id == uuid.Nil {
			send(c, nil, domain.ErrInvalid)
			return
		}
		entry = id
	}
	var decision *app.TurnaroundImage
	if write {
		decision = &app.TurnaroundImage{}
		if !decodeConversation(c, decision) {
			return
		}
	}
	result, err := h.turnarounds.CharacterTurnaround(c.Request.Context(), identityhttp.Principal(c), a, entry, decision)
	send(c, result, err)
}
