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

type assetDraftAction func(context.Context, identity.Principal, domain.Authority, uuid.UUID, *app.AssetDraftDecision) (app.AssetDraft, error)

// WithAssetDrafts binds the creator-only project setting actions.
func (h *PublicHandler) WithAssetDrafts(action assetDraftAction) *PublicHandler {
	h.assetDraft = action
	return h
}

// PreviewAssetDraft reads a selected setting.
// @Summary 核对当前候选设定与采用记录
// @ID previewAgentAssetDraft
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "交付运行UUID"
// @Param node path string true "候选设定节点UUID"
// @Success 200 {object} app.AssetDraft
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/asset-drafts/{node} [get]
func (h *PublicHandler) PreviewAssetDraft(c *gin.Context) { h.resolveAssetDraft(c, false) }

// AdoptAssetDraft confirms a selected setting.
// @Summary 采用或合并并确认项目设定
// @ID adoptAgentAssetDraft
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "交付运行UUID"
// @Param node path string true "候选设定节点UUID"
// @Accept json
// @Param decision body app.AssetDraftDecision true "作者核对的候选及合并目标"
// @Success 200 {object} app.AssetDraft
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/asset-drafts/{node} [post]
func (h *PublicHandler) AdoptAssetDraft(c *gin.Context) { h.resolveAssetDraft(c, true) }

func (h *PublicHandler) resolveAssetDraft(c *gin.Context, write bool) {
	if _, ok := h.scope(c, write); !ok {
		return
	}
	a, ok := h.authority(c)
	if !ok {
		return
	}
	id, ok := httpapi.PathUUID(c, "node")
	if !ok {
		return
	}
	if h.assetDraft == nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	var decision *app.AssetDraftDecision
	if write {
		decision = &app.AssetDraftDecision{}
		if !decodeConversation(c, decision) {
			return
		}
	}
	result, err := h.assetDraft(c.Request.Context(), identityhttp.Principal(c), a, id, decision)
	send(c, result, err)
}
