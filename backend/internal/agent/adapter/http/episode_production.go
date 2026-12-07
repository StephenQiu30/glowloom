package http

import (
	"context"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// CreateEpisodeStoryboard materializes an editable, deterministic three-shot plan.
// @Summary 从已采用剧本生成本场基础分镜
// @ID createEpisodeStoryboard
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param eid path string true "分集UUID"
// @Param body body app.StoryboardRequest true "已核对的场次"
// @Success 200 {object} app.EpisodeProduction
// @Router /api/projects/{pid}/agent/episodes/{eid}/storyboard [post]
func (h *PublicHandler) CreateEpisodeStoryboard(c *gin.Context) {
	s, id, ok := h.episodeAccess(c, true)
	if !ok {
		return
	}
	var input app.StoryboardRequest
	if !decodeConversation(c, &input) {
		return
	}
	result, err := h.episode.CreateEpisodeStoryboard(c.Request.Context(), s, id, input)
	send(c, result, err)
}

type episodeActions interface {
	CreateEpisodeStoryboard(context.Context, domain.Scope, uuid.UUID, app.StoryboardRequest) (app.EpisodeProduction, error)
	AdoptEpisodeTake(context.Context, domain.Scope, uuid.UUID, app.EpisodeTakeChoice) (app.SceneTimelineShot, error)
	EpisodeProduction(context.Context, domain.Scope, uuid.UUID, *app.EpisodeSettings) (app.EpisodeProduction, error)
	EpisodeTimeline(context.Context, domain.Scope, uuid.UUID, app.EpisodeAssembly) (app.SceneTimeline, error)
}

// WithEpisodeProduction binds the scoped episode production commands.
func (h *PublicHandler) WithEpisodeProduction(actions episodeActions) *PublicHandler {
	h.episode = actions
	return h
}

func (h *PublicHandler) episodeAccess(c *gin.Context, write bool) (domain.Scope, uuid.UUID, bool) {
	s, ok := h.scope(c, write)
	if !ok {
		return s, uuid.Nil, false
	}
	id, ok := httpapi.PathUUID(c, "eid")
	if !ok {
		return s, uuid.Nil, false
	}
	if h.episode == nil {
		send(c, nil, domain.ErrUnavailable)
		return s, id, false
	}
	return s, id, true
}

// GetEpisodeProduction reads the formal scene list and accepted continuity settings.
// @Summary 读取整集分场与跨场设定
// @ID getAgentEpisodeProduction
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param eid path string true "分集UUID"
// @Success 200 {object} app.EpisodeProduction
// @Router /api/projects/{pid}/agent/episodes/{eid}/production [get]
func (h *PublicHandler) GetEpisodeProduction(c *gin.Context) {
	s, id, ok := h.episodeAccess(c, false)
	if !ok {
		return
	}
	result, err := h.episode.EpisodeProduction(c.Request.Context(), s, id, nil)
	send(c, result, err)
}

// SetEpisodeProduction adopts the reviewed versions for this episode.
// @Summary 采用整集角色和道具版本
// @ID setAgentEpisodeProduction
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param eid path string true "分集UUID"
// @Param body body app.EpisodeSettings true "采用的项目设定"
// @Success 200 {object} app.EpisodeProduction
// @Router /api/projects/{pid}/agent/episodes/{eid}/production [put]
func (h *PublicHandler) SetEpisodeProduction(c *gin.Context) {
	s, id, ok := h.episodeAccess(c, true)
	if !ok {
		return
	}
	var input app.EpisodeSettings
	if !decodeConversation(c, &input) {
		return
	}
	if input.ExpectedRevision < 0 || input.References == nil {
		send(c, nil, domain.ErrInvalid)
		return
	}
	result, err := h.episode.EpisodeProduction(c.Request.Context(), s, id, &input)
	send(c, result, err)
}

// AssembleEpisodeTimeline previews or assembles the complete reviewed cut.
// @Summary 核对并创建整集时间线
// @ID assembleAgentEpisodeTimeline
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param eid path string true "分集UUID"
// @Param body body app.EpisodeAssembly true "按场次选择的分镜回执与核对摘要"
// @Success 200 {object} app.SceneTimeline
// @Router /api/projects/{pid}/agent/episodes/{eid}/timeline [post]
func (h *PublicHandler) AssembleEpisodeTimeline(c *gin.Context) {
	s, id, ok := h.episodeAccess(c, true)
	if !ok {
		return
	}
	var input app.EpisodeAssembly
	if !decodeConversation(c, &input) {
		return
	}
	result, err := h.episode.EpisodeTimeline(c.Request.Context(), s, id, input)
	send(c, result, err)
}

// AdoptEpisodeTake adopts an existing project video for the selected shot.
// @Summary 为本集分镜采用项目视频
// @ID adoptAgentEpisodeTake
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param eid path string true "分集UUID"
// @Param body body app.EpisodeTakeChoice true "镜头与新旧素材版本"
// @Success 200 {object} app.SceneTimelineShot
// @Router /api/projects/{pid}/agent/episodes/{eid}/takes [post]
func (h *PublicHandler) AdoptEpisodeTake(c *gin.Context) {
	s, id, ok := h.episodeAccess(c, true)
	if !ok {
		return
	}
	var input app.EpisodeTakeChoice
	if !decodeConversation(c, &input) {
		return
	}
	result, err := h.episode.AdoptEpisodeTake(c.Request.Context(), s, id, input)
	send(c, result, err)
}
