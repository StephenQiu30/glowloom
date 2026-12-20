package http

import (
	"context"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// SkillStore owns private, versioned skill admission and reads.
type SkillStore interface {
	PublishSkill(context.Context, identity.Principal, uuid.UUID, uuid.UUID, string, domain.SkillPublication) (domain.SkillVersion, error)
	ListPublicMethods(context.Context) ([]domain.SkillVersion, error)
	InstallSkill(context.Context, identity.Principal, uuid.UUID, domain.SkillInput) (domain.SkillVersion, error)
	ListSkills(context.Context, identity.Principal, uuid.UUID) ([]domain.SkillVersion, error)
	DiscoverSkills(context.Context, domain.Grant) ([]domain.SkillVersion, error)
	SetSkillEnabled(context.Context, identity.Principal, uuid.UUID, uuid.UUID, string, bool) (domain.SkillVersion, error)
	ReadSkill(context.Context, domain.Grant, uuid.UUID, string, string, string) (domain.SkillContent, error)
}

// WithSkills injects the owning skill store for internal business routes.
func (h *BusinessHandler) WithSkills(store SkillStore) *BusinessHandler { h.skills = store; return h }
func (h *BusinessHandler) registerSkills(g *gin.RouterGroup) {
	g.POST("/skills/discover", h.discoverSkills)
	g.POST("/skills/:id/load", h.loadSkill)
}

// SkillManagementHandler serves published catalogs and private immutable packages.
type SkillManagementHandler struct {
	store    SkillStore
	builtins func(context.Context, uuid.UUID) ([]domain.SkillVersion, error)
}

// SkillEnabledRequest requests a versioned skill availability change.
type SkillEnabledRequest struct {
	Enabled bool `json:"enabled"`
}

// RegisterSkillManagement keeps install/version/enable authority in Go.
func RegisterSkillManagement(g *gin.RouterGroup, store SkillStore, builtins func(context.Context, uuid.UUID) ([]domain.SkillVersion, error)) {
	h := &SkillManagementHandler{store: store, builtins: builtins}
	g.GET("/projects/:pid/agent/skills", h.List)
	g.POST("/projects/:pid/agent/skills", h.Install)
	g.POST("/projects/:pid/agent/skills/:id/versions/:version/enabled", h.SetEnabled)
	g.POST("/projects/:pid/agent/skills/:id/versions/:version/publication", h.Publish)
}

// RegisterSkillCatalog exposes the Agent's published catalog without a project context.
func RegisterSkillCatalog(g *gin.RouterGroup, store SkillStore, catalog func(context.Context, uuid.UUID) ([]domain.SkillVersion, error)) {
	h := &SkillManagementHandler{store: store, builtins: catalog}
	g.GET("/skills/catalog", h.Catalog)
}

// Catalog lists only public Skill metadata; package contents remain inside Agent.
// @Summary 列出已发布的公开技能
// @ID listExploreSkills
// @Tags Agent
// @Produce json
// @Success 200 {array} domain.SkillVersion
// @Failure 503 {object} map[string]interface{}
// @Router /api/skills/catalog [get]
func (h *SkillManagementHandler) Catalog(c *gin.Context) {
	if h.builtins == nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	skills, err := h.builtins(c.Request.Context(), uuid.Nil)
	if err != nil {
		send(c, nil, err)
		return
	}
	if h.store != nil {
		methods, err := h.store.ListPublicMethods(c.Request.Context())
		if err != nil {
			send(c, nil, err)
			return
		}
		skills = append(skills, methods...)
	}
	public := make([]domain.SkillVersion, 0, len(skills))
	for _, skill := range skills {
		if skill.Enabled && (skill.SourceKind == "builtin" || skill.SourceKind == "marketplace") {
			public = append(public, skill)
		}
	}
	send(c, public, nil)
}

// List reads selectable builtin and installed Skill versions after project authorization.
// @Summary 列出项目创作空间可用的 Skill
// @ID listAgentSkills
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Success 200 {array} domain.SkillVersion
// @Router /api/projects/{pid}/agent/skills [get]
func (h *SkillManagementHandler) List(c *gin.Context) {
	pid, ok := httpapi.PathUUID(c, "pid")
	if !ok {
		return
	}
	out, err := h.store.ListSkills(c.Request.Context(), identityhttp.Principal(c), pid)
	if err != nil {
		send(c, nil, err)
		return
	}
	if h.builtins != nil {
		builtins, err := h.builtins(c.Request.Context(), pid)
		if err != nil {
			send(c, nil, err)
			return
		}
		out = append(builtins, out...)
	}
	send(c, out, nil)
}

// Install validates and installs a private immutable Skill package version.
// @Summary 导入私有 Skill 不可变版本
// @ID installAgentSkill
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param body body domain.SkillInput true "完整 Skill 包"
// @Success 200 {object} domain.SkillVersion
// @Router /api/projects/{pid}/agent/skills [post]
func (h *SkillManagementHandler) Install(c *gin.Context) {
	pid, ok := httpapi.PathUUID(c, "pid")
	if !ok {
		return
	}
	var in domain.SkillInput
	if !httpapi.Decode(c, &in) {
		return
	}
	out, err := h.store.InstallSkill(c.Request.Context(), identityhttp.Principal(c), pid, in)
	send(c, out, err)
}

// Publish makes an immutable version selectable by pin, or withdraws it.
// @Summary 发布或撤回指定 Skill 版本
// @ID publishAgentSkill
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param id path string true "Skill UUID"
// @Param version path string true "Skill 版本"
// @Param body body domain.SkillPublication true "发布范围与已核对的版本"
// @Success 200 {object} domain.SkillVersion
// @Router /api/projects/{pid}/agent/skills/{id}/versions/{version}/publication [post]
func (h *SkillManagementHandler) Publish(c *gin.Context) {
	pid, ok := httpapi.PathUUID(c, "pid")
	if !ok {
		return
	}
	id, ok := httpapi.PathUUID(c, "id")
	if !ok {
		return
	}
	var in domain.SkillPublication
	if !httpapi.Decode(c, &in) {
		return
	}
	out, err := h.store.PublishSkill(c.Request.Context(), identityhttp.Principal(c), pid, id, c.Param("version"), in)
	send(c, out, err)
}

// SetEnabled changes live package authority without changing immutable content.
// @Summary 启停指定 Skill 版本
// @ID setAgentSkillEnabled
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param id path string true "Skill UUID"
// @Param version path string true "Skill 版本"
// @Param body body SkillEnabledRequest true "启停设置"
// @Success 200 {object} domain.SkillVersion
// @Router /api/projects/{pid}/agent/skills/{id}/versions/{version}/enabled [post]
func (h *SkillManagementHandler) SetEnabled(c *gin.Context) {
	pid, ok := httpapi.PathUUID(c, "pid")
	if !ok {
		return
	}
	id, ok := httpapi.PathUUID(c, "id")
	if !ok {
		return
	}
	var in SkillEnabledRequest
	if !httpapi.Decode(c, &in) {
		return
	}
	out, err := h.store.SetSkillEnabled(c.Request.Context(), identityhttp.Principal(c), pid, id, c.Param("version"), in.Enabled)
	send(c, out, err)
}

// @Summary discoverSkills
// @ID discoverSkills
// @Tags business
// @Accept json
// @Produce json
// @Security ServiceIdentity
// @Param X-Agent-Audience header string true "Agent audience"
// @Param body body businessSkillDiscover true "Request"
// @Success 200 {array} domain.SkillVersion
// @Failure 400 {object} map[string]interface{}
// @Failure 401 {object} map[string]interface{}
// @Failure 403 {object} map[string]interface{}
// @Failure 404 {object} map[string]interface{}
// @Failure 409 {object} map[string]interface{}
// @Failure 422 {object} map[string]interface{}
// @Failure 503 {object} map[string]interface{}
// @Router /internal/agent-business/skills/discover [post]
func (h *BusinessHandler) discoverSkills(c *gin.Context) {
	var in businessSkillDiscover
	if !httpapi.Decode(c, &in) {
		return
	}
	if h.skills == nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	out, err := h.skills.DiscoverSkills(c.Request.Context(), in.Grant)
	send(c, out, err)
}

// @Summary loadSkill
// @ID loadSkill
// @Tags business
// @Accept json
// @Produce json
// @Security ServiceIdentity
// @Param X-Agent-Audience header string true "Agent audience"
// @Param id path string true "id"
// @Param body body businessSkillLoad true "Request"
// @Success 200 {object} domain.SkillContent
// @Failure 400 {object} map[string]interface{}
// @Failure 401 {object} map[string]interface{}
// @Failure 403 {object} map[string]interface{}
// @Failure 404 {object} map[string]interface{}
// @Failure 409 {object} map[string]interface{}
// @Failure 422 {object} map[string]interface{}
// @Failure 503 {object} map[string]interface{}
// @Router /internal/agent-business/skills/{id}/load [post]
func (h *BusinessHandler) loadSkill(c *gin.Context) {
	id, ok := httpapi.PathUUID(c, "id")
	if !ok {
		return
	}
	var in businessSkillLoad
	if !httpapi.Decode(c, &in) {
		return
	}
	if h.skills == nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	out, err := h.skills.ReadSkill(c.Request.Context(), in.Grant, id, in.Version, in.ResourceHash, in.ResourcePath)
	send(c, out, err)
}
