package http

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	stdhttp "net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// ProjectAccess checks the caller's current access to an Agent project.
type ProjectAccess interface {
	AuthorizeProject(context.Context, identity.Principal, uuid.UUID, bool) error
}

// Runtime sends authenticated requests to the independent Agent runtime.
type Runtime interface {
	Request(context.Context, string, map[string]string, url.Values, any, string) (*stdhttp.Response, error)
}

// PublicHandler serves private Agent conversations under current business authority.
type PublicHandler struct {
	turnarounds            turnaroundOwner
	assetDraft             assetDraftActions
	products               productActions
	episode                episodeActions
	sceneTimeline          func(context.Context, domain.Authority, string) (app.SceneTimeline, error)
	shotDrafts             ShotDrafts
	shotField              func(context.Context, domain.Authority, uuid.UUID, string) (app.ShotFieldDecision, error)
	evidenceCurrent        func(context.Context, domain.Scope, uuid.UUID, uuid.UUID) (bool, error)
	store                  app.BusinessStore
	access                 ProjectAccess
	runtime                Runtime
	canvas                 func(context.Context, identity.Principal, uuid.UUID, uuid.UUID) error
	privateCanvas          func(context.Context, identity.Principal, uuid.UUID, uuid.UUID, string) (*uuid.UUID, error)
	controls               app.ControlStatusReader
	inputs                 app.ConversationInputFreezer
	storyboardTargets      func(context.Context, identity.Principal, uuid.UUID, uuid.UUID, string) ([]app.StoryboardTarget, error)
	operationsSettled      func(context.Context, domain.Scope, []uuid.UUID) (bool, error)
	operationReceipt       func(context.Context, domain.Scope, uuid.UUID) (app.ConversationOperation, error)
	history                app.ConversationHistoryReader
	historyProjects        historyProjectReader
	unresolved             app.UnresolvedConversationReader
	projectMemory          func(context.Context, uuid.UUID) (any, string, error)
	projectEvidenceVersion func(context.Context, uuid.UUID) (string, error)
	concurrent             chan struct{}
	sseConcurrent          chan struct{}
	sseAuthCheckInterval   time.Duration
}

const (
	defaultAgentRPCConcurrency = 128
	defaultAgentSSEConcurrency = 512
	defaultSSEAuthCheckPeriod  = 2 * time.Second
)

// NewPublicHandler injects business authority, project access and the runtime client.
func NewPublicHandler(store app.BusinessStore, access ProjectAccess, runtime Runtime) *PublicHandler {
	return &PublicHandler{
		store:                store,
		access:               access,
		runtime:              runtime,
		concurrent:           make(chan struct{}, defaultAgentRPCConcurrency),
		sseConcurrent:        make(chan struct{}, defaultAgentSSEConcurrency),
		sseAuthCheckInterval: defaultSSEAuthCheckPeriod,
	}
}

// WithCanvasAccess injects current access checks for an optional canvas scope.
func (h *PublicHandler) WithCanvasAccess(check func(context.Context, identity.Principal, uuid.UUID, uuid.UUID) error) *PublicHandler {
	h.canvas = check
	return h
}

// WithPrivateCanvas provisions a canvas in the current project for a private session.
func (h *PublicHandler) WithPrivateCanvas(create func(context.Context, identity.Principal, uuid.UUID, uuid.UUID, string) (*uuid.UUID, error)) *PublicHandler {
	h.privateCanvas = create
	return h
}

// WithShotDrafts binds the editable media inputs to their canvas owner.
func (h *PublicHandler) WithShotDrafts(drafts ShotDrafts) *PublicHandler {
	h.shotDrafts = drafts
	return h
}

// WithShotFields installs the user-facing single-field decision owner.
func (h *PublicHandler) WithShotFields(decide func(context.Context, domain.Authority, uuid.UUID, string) (app.ShotFieldDecision, error)) *PublicHandler {
	h.shotField = decide
	return h
}

// WithProjectMemory injects an authorized project memory reader for L3 authority constraints.
func (h *PublicHandler) WithProjectMemory(read func(context.Context, uuid.UUID) (any, string, error)) *PublicHandler {
	h.projectMemory = read
	return h
}

// WithProjectEvidenceVersion injects a reader for the project's current evidence snapshot hash.
func (h *PublicHandler) WithProjectEvidenceVersion(read func(context.Context, uuid.UUID) (string, error)) *PublicHandler {
	h.projectEvidenceVersion = read
	return h
}

// Register installs this handler's HTTP routes with isolated concurrency pools
// so long-lived SSE streams cannot starve short REST RPC endpoints.
func (h *PublicHandler) Register(g *gin.RouterGroup) {
	if h.concurrent == nil {
		h.concurrent = make(chan struct{}, defaultAgentRPCConcurrency)
	}
	if h.sseConcurrent == nil {
		h.sseConcurrent = make(chan struct{}, defaultAgentSSEConcurrency)
	}
	limitSlots := func(slots chan struct{}) gin.HandlerFunc {
		return func(c *gin.Context) {
			c.Header("Cache-Control", "no-store")
			select {
			case slots <- struct{}{}:
				defer func() { <-slots }()
				c.Next()
			default:
				c.AbortWithStatusJSON(503, gin.H{"code": "agent_busy"})
			}
		}
	}
	sse := g.Group("", limitSlots(h.sseConcurrent))
	sse.GET("/projects/:pid/agent/sessions/:sid/runs/:rid/events", h.Events)

	g = g.Group("", limitSlots(h.concurrent))
	g.GET("/projects/:pid/agent/episodes/:eid/production", h.GetEpisodeProduction)
	g.PUT("/projects/:pid/agent/episodes/:eid/production", h.SetEpisodeProduction)
	g.POST("/projects/:pid/agent/episodes/:eid/storyboard", h.CreateEpisodeStoryboard)
	g.POST("/projects/:pid/agent/episodes/:eid/takes", h.AdoptEpisodeTake)
	g.POST("/projects/:pid/agent/episodes/:eid/timeline", h.AssembleEpisodeTimeline)
	g.GET("/projects/:pid/agent/sessions/:sid/runs/:rid/scene-timeline", h.GetSceneTimeline)
	g.POST("/projects/:pid/agent/sessions/:sid/runs/:rid/scene-timeline", h.CreateSceneTimeline)
	g.POST("/projects/:pid/agent/sessions/:sid/runs/:rid/scene-timeline/takes", h.AdoptProductTake)
	g.POST("/projects/:pid/agent/sessions/:sid/runs/:rid/scene-timeline/packaging", h.ChangePackaging)
	g.POST("/projects/:pid/agent/characters/:cid/turnaround", h.BindCharacterImage)
	g.GET("/projects/:pid/agent/sessions/:sid/runs/:rid/character-turnaround", h.GetCharacterTurnaround)
	g.POST("/projects/:pid/agent/sessions/:sid/runs/:rid/character-turnaround", h.AdoptCharacterTurnaround)
	g.GET("/projects/:pid/agent/sessions/:sid/runs/:rid/asset-drafts/:node", h.PreviewAssetDraft)
	g.GET("/projects/:pid/agent/sessions/:sid/runs/:rid/asset-drafts/:node/batch", h.PreviewAssetDraftBatch)
	g.POST("/projects/:pid/agent/sessions/:sid/runs/:rid/asset-drafts/:node", h.AdoptAssetDraft)
	g.POST("/projects/:pid/agent/sessions/:sid/runs/:rid/shot-drafts/:node/video", h.PrepareShotVideo)
	g.POST("/projects/:pid/agent/sessions/:sid/runs/:rid/shot-drafts/:node/image", h.PrepareShotImage)
	g.GET("/projects/:pid/agent/sessions/:sid/runs/:rid/shot-fields/:proposal", h.GetShotField)
	g.POST("/projects/:pid/agent/sessions/:sid/runs/:rid/shot-fields/:proposal", h.DecideShotField)
	g.GET("/agent/history", h.ListHistory)
	g.GET("/projects/:pid/agent/sessions", h.List)
	g.POST("/projects/:pid/agent/sessions", h.Create)
	g.POST("/projects/:pid/agent/conversation-operations", h.AttachOperation)
	g.GET("/projects/:pid/agent/sessions/:sid", h.Read)
	g.PATCH("/projects/:pid/agent/sessions/:sid", h.Update)
	g.POST("/projects/:pid/agent/sessions/:sid/runs", h.Start)
	g.GET("/projects/:pid/agent/sessions/:sid/runs/:rid", h.Run)
	g.GET("/projects/:pid/agent/sessions/:sid/runs/:rid/interaction", h.RunInteraction)
	g.POST("/projects/:pid/agent/sessions/:sid/runs/:rid/inputs", h.SubmitRunInput)
	g.POST("/projects/:pid/agent/sessions/:sid/runs/:rid/inputs/withdraw", h.WithdrawRunInput)
	g.POST("/projects/:pid/agent/sessions/:sid/runs/:rid/interaction", h.RespondRunInteraction)
	g.POST("/projects/:pid/agent/sessions/:sid/runs/:rid/commands", h.Command)
	g.GET("/projects/:pid/agent/sessions/:sid/runs/:rid/commands/current", h.ControlStatus)
	g.GET("/projects/:pid/agent/sessions/:sid/runs", h.Runs)
	g.GET("/projects/:pid/agent/sessions/:sid/submissions/current", h.CurrentSubmission)
	g.GET("/projects/:pid/agent/sessions/:sid/submissions/:requestId", h.Submission)
	g.GET("/projects/:pid/agent/sessions/:sid/runs/:rid/messages", h.Messages)
	g.GET("/projects/:pid/agent/sessions/:sid/runs/:rid/messages/:messageId", h.Message)
	g.GET("/projects/:pid/agent/memory/preferences", h.ListMemoryPreferences)
	g.PUT("/projects/:pid/agent/memory/preferences", h.UpsertMemoryPreference)
	g.DELETE("/projects/:pid/agent/memory/preferences/:prefId", h.DeleteMemoryPreference)
}
func (h *PublicHandler) scope(c *gin.Context, write bool) (domain.Scope, bool) {
	pid, ok := httpapi.PathUUID(c, "pid")
	if !ok {
		return domain.Scope{}, false
	}
	actor := identityhttp.Principal(c)
	if h.access == nil || h.runtime == nil || !(domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: pid}).Valid() {
		send(c, nil, domain.ErrUnavailable)
		return domain.Scope{}, false
	}
	if err := h.access.AuthorizeProject(c.Request.Context(), actor, pid, write); err != nil {
		send(c, nil, err)
		return domain.Scope{}, false
	}
	return domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: pid}, true
}
func scopeQuery(s domain.Scope) url.Values {
	return url.Values{
		"actor_id": {s.ActorID.String()}, "org_id": {s.OrgID.String()},
		"scope_id": {s.ScopeID.String()}, "project_id": {s.ProjectID.String()},
	}
}
func canvasString(id *uuid.UUID) *string {
	if id == nil {
		return nil
	}
	v := id.String()
	return &v
}
func (h *PublicHandler) proxy(c *gin.Context, operation string, scope domain.Scope, body any) {
	if h.runtime == nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	params := map[string]string{}
	if sid := c.Param("sid"); sid != "" {
		parsed, err := uuid.Parse(sid)
		if err != nil {
			send(c, nil, domain.ErrInvalid)
			return
		}
		params["sid"] = parsed.String()
	}
	if rid := c.Param("rid"); rid != "" {
		if _, err := uuid.Parse(rid); err != nil {
			send(c, nil, domain.ErrInvalid)
			return
		}
		params["rid"] = rid
	}
	if value := c.Param("requestId"); value != "" {
		if _, err := uuid.Parse(value); err != nil {
			send(c, nil, domain.ErrInvalid)
			return
		}
		params["requestId"] = value
	}
	if value := c.Param("messageId"); value != "" {
		if len(value) > 256 {
			send(c, nil, domain.ErrInvalid)
			return
		}
		params["messageId"] = value
	}
	if value := c.Param("prefId"); value != "" {
		parsed, err := uuid.Parse(value)
		if err != nil {
			send(c, nil, domain.ErrInvalid)
			return
		}
		params["prefId"] = parsed.String()
	}
	query := scopeQuery(scope)
	if operation == "listAgentRuns" && c.Query("include_operations") == "true" {
		query.Set("include_operations", "true")
	}
	if request, ok := body.(runtimeclient.AttachOperationRequest); ok {
		params["sid"] = request.SessionID
	}
	if operation == "deleteAgentMemoryPreference" {
		if raw, found := c.GetQueryArray("expected_updated_at"); found {
			if len(raw) != 1 || !validPreferenceTime(raw[0]) {
				send(c, nil, domain.ErrInvalid)
				return
			}
			query.Set("expected_updated_at", raw[0])
		}
	}
	for _, key := range []string{"limit", "cursor", "before", "through"} {
		if value := c.Query(key); value != "" {
			query.Set(key, value)
		}
	}
	response, err := h.runtime.Request(c.Request.Context(), operation, params, query, body, "")
	if err != nil {
		send(c, nil, err)
		return
	}
	// Closing the read-only response cannot change the received result.
	defer func() { _ = response.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(response.Body, (8<<20)+1))
	if err != nil || len(data) > 8<<20 || !json.Valid(data) {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	if response.StatusCode == stdhttp.StatusConflict {
		// The runtime's string error field is internal. Use the same public
		// problem codes as the business-side check, including a concurrent insert.
		var failure struct {
			Error string `json:"error"`
		}
		if json.Unmarshal(data, &failure) == nil {
			switch failure.Error {
			case "run_already_active":
				if operation == "updateAgentSession" {
					httpapi.WriteProblem(c, stdhttp.StatusConflict, "session_has_active_run", nil)
				} else {
					send(c, nil, domain.ErrConflict)
				}
				return
			case "revision_conflict", "idempotency_conflict":
				send(c, nil, domain.ErrConflict)
				return
			}
		}
	}
	if response.StatusCode >= 200 && response.StatusCode < 300 && h.evidenceCurrent != nil {
		data, err = h.filterEvidenceHistory(c.Request.Context(), operation, scope, params, data)
		if err != nil {
			send(c, nil, err)
			return
		}
	}
	if response.StatusCode >= 200 && response.StatusCode < 300 && (operation == "getAgentSession" || operation == "createAgentSession" || operation == "updateAgentSession" || operation == "attachAgentOperation") {
		var session runtimeclient.SessionView
		if json.Unmarshal(data, &session) != nil || session.ActorId != scope.ActorID.String() || session.OrgId != scope.OrgID.String() || session.ScopeId != scope.ScopeID.String() || session.ProjectId != scope.ProjectID.String() || (params["sid"] != "" && session.Id != params["sid"]) {
			send(c, nil, domain.ErrNotFound)
			return
		}
		if operation == "createAgentSession" && scope.CanvasID != nil && (session.CanvasId == nil || *session.CanvasId != scope.CanvasID.String()) {
			send(c, nil, domain.ErrUnavailable)
			return
		}
	}
	if response.StatusCode >= 200 && response.StatusCode < 300 && operation == "listAgentSessions" {
		var page struct {
			Items      []json.RawMessage `json:"items"`
			NextCursor string            `json:"next_cursor,omitempty"`
		}
		if json.Unmarshal(data, &page) != nil || page.Items == nil {
			send(c, nil, domain.ErrUnavailable)
			return
		}
		filtered := make([]json.RawMessage, 0, len(page.Items))
		for _, item := range page.Items {
			var session runtimeclient.SessionView
			if json.Unmarshal(item, &session) != nil {
				send(c, nil, domain.ErrUnavailable)
				return
			}
			if session.ActorId == scope.ActorID.String() && session.OrgId == scope.OrgID.String() && session.ScopeId == scope.ScopeID.String() && session.ProjectId == scope.ProjectID.String() {
				if h.evidenceCurrent != nil && session.Run != nil {
					item, err = h.filterEvidenceHistory(c.Request.Context(), "getAgentSession", scope, map[string]string{"sid": session.Id}, item)
					if err != nil {
						send(c, nil, err)
						return
					}
				}
				filtered = append(filtered, item)
			}
		}
		page.Items = filtered
		c.JSON(response.StatusCode, page)
		return
	}

	if response.StatusCode >= 200 && response.StatusCode < 300 {
		if operation == "getCurrentAgentSubmission" && h.unresolved != nil {
			ids, readErr := h.unresolved.UnresolvedConversationRuns(c.Request.Context(), identityhttp.Principal(c), scope.ProjectID, uuid.MustParse(c.Param("sid")))
			if readErr != nil {
				send(c, nil, readErr)
				return
			}
			var result map[string]json.RawMessage
			if json.Unmarshal(data, &result) != nil {
				send(c, nil, domain.ErrUnavailable)
				return
			}
			var prior []uuid.UUID
			_ = json.Unmarshal(result["unresolved_run_ids"], &prior)
			if prior == nil {
				prior = make([]uuid.UUID, 0)
			}
			seen := map[uuid.UUID]bool{}
			for _, id := range prior {
				seen[id] = true
			}
			for _, id := range ids {
				if !seen[id] {
					prior = append(prior, id)
					seen[id] = true
				}
			}
			result["unresolved_run_ids"], _ = json.Marshal(prior)
			data, _ = json.Marshal(result)
		}
		if h.history != nil && (operation == "getAgentSession" || operation == "getAgentRun") {
			var result map[string]json.RawMessage
			if json.Unmarshal(data, &result) != nil {
				send(c, nil, domain.ErrUnavailable)
				return
			}
			run := result
			if operation == "getAgentSession" && len(result["run"]) > 0 && string(result["run"]) != "null" {
				run = map[string]json.RawMessage{}
				if json.Unmarshal(result["run"], &run) != nil {
					send(c, nil, domain.ErrUnavailable)
					return
				}
			}
			if raw := run["input"]; len(raw) > 0 && string(raw) != "null" {
				filtered, readErr := h.history.ReadConversationInput(c.Request.Context(), identityhttp.Principal(c), scope.ProjectID, raw)
				if readErr != nil {
					send(c, nil, readErr)
					return
				}
				run["input"] = filtered
				// The internal goal is compiled source context, never a second public copy.
				var view struct {
					PlainText string `json:"plain_text"`
				}
				_ = json.Unmarshal(filtered, &view)
				run["goal"], _ = json.Marshal(view.PlainText)
				if operation == "getAgentSession" {
					result["run"], _ = json.Marshal(run)
				}
				data, _ = json.Marshal(result)
			}
		}
	}
	c.Data(response.StatusCode, "application/json", data)
}

// CreateRequest is public input; identity and scope are supplied by Go.
type CreateRequest struct {
	RequestID           uuid.UUID  `json:"request_id"`
	Title               string     `json:"title"`
	CanvasID            *uuid.UUID `json:"canvas_id,omitempty"`
	CreatePrivateCanvas bool       `json:"create_private_canvas,omitempty"`
}

// Create opens an actor-private session in the independent Agent service.
// @Summary 新建项目 Agent 私有会话
// @ID createAgentSession
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param body body CreateRequest true "会话"
// @Success 201 {object} runtimeclient.SessionView
// @Failure 409 {object} map[string]interface{} "agent_private_canvas_target_required 表示当前空间的画布目标不可用，会话尚未受理；agent_revision_conflict 表示幂等冲突"
// @Failure 503 {object} map[string]interface{} "agent_unavailable 表示暂时无法确认结果，可用原请求键重试"
// @Router /api/projects/{pid}/agent/sessions [post]
func (h *PublicHandler) Create(c *gin.Context) {
	scope, ok := h.scope(c, true)
	if !ok {
		return
	}
	var in CreateRequest
	if !httpapi.Decode(c, &in) {
		return
	}
	if in.RequestID == uuid.Nil || strings.TrimSpace(in.Title) == "" || utf8.RuneCountInString(in.Title) > 240 {
		send(c, nil, domain.ErrInvalid)
		return
	}
	scope.CanvasID = in.CanvasID
	if in.CreatePrivateCanvas && scope.CanvasID == nil {
		if h.privateCanvas == nil {
			send(c, nil, domain.ErrUnavailable)
			return
		}
		canvasID, err := h.privateCanvas(c.Request.Context(), identityhttp.Principal(c), scope.ProjectID, in.RequestID, in.Title)
		if err != nil {
			send(c, nil, err)
			return
		}
		if canvasID == nil || *canvasID == uuid.Nil {
			send(c, nil, domain.ErrUnavailable)
			return
		}
		scope.CanvasID = canvasID
	}
	if !h.checkCanvas(c, scope) {
		return
	}
	body := runtimeclient.CreateSessionRequest{ActorId: scope.ActorID.String(), OrgId: scope.OrgID.String(), ScopeId: scope.ScopeID.String(), ProjectId: scope.ProjectID.String(), CanvasId: canvasString(scope.CanvasID), RequestId: in.RequestID.String(), ContentHash: domain.ContentHash(in), Title: in.Title}
	h.proxy(c, "createAgentSession", scope, body)
}
func (h *PublicHandler) checkCanvas(c *gin.Context, scope domain.Scope) bool {
	if scope.CanvasID == nil {
		return true
	}
	if *scope.CanvasID == uuid.Nil || h.canvas == nil {
		send(c, nil, domain.ErrInvalid)
		return false
	}
	if err := h.canvas(c.Request.Context(), identityhttp.Principal(c), scope.ProjectID, *scope.CanvasID); err != nil {
		send(c, nil, err)
		return false
	}
	return true
}

// ProjectSession only includes the creator's idempotency key on this
// actor-scoped project list. It carries no authority for reading a run.
type ProjectSession struct {
	runtimeclient.SessionView
	RequestID *uuid.UUID `json:"request_id,omitempty"`
}

// ProjectSessionPage lists one page of the signed-in actor’s project sessions.
type ProjectSessionPage struct {
	Items      []ProjectSession `json:"items" binding:"required"`
	NextCursor *string          `json:"next_cursor,omitempty"`
}

// List reads the current actor's sessions.
// @Summary 当前项目我的 Agent 会话
// @ID listAgentSessions
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param limit query int false "页大小，默认20，最大50"
// @Param cursor query string false "历史游标"
// @Success 200 {object} ProjectSessionPage
// @Router /api/projects/{pid}/agent/sessions [get]
func (h *PublicHandler) List(c *gin.Context) {
	scope, ok := h.scope(c, false)
	if ok {
		h.proxy(c, "listAgentSessions", scope, nil)
	}
}

// Read reads one private session with its consistent snapshot cursor.
// @Summary 读取 Agent 会话
// @ID getAgentSession
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Success 200 {object} runtimeclient.SessionView
// @Router /api/projects/{pid}/agent/sessions/{sid} [get]
func (h *PublicHandler) Read(c *gin.Context) {
	scope, ok := h.scope(c, false)
	if ok {
		h.proxy(c, "getAgentSession", scope, nil)
	}
}

// UpdateSessionRequest describes a single history operation.
type UpdateSessionRequest struct {
	Action string  `json:"action" binding:"required" enums:"pin,unpin,rename,delete"`
	Title  *string `json:"title,omitempty" maxLength:"240"`
}

// Update pins, unpins, renames, or removes an owned conversation from history.
// @Summary 管理 Agent 对话历史
// @ID updateAgentSession
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param input body UpdateSessionRequest true "历史操作"
// @Success 200 {object} runtimeclient.SessionView
// @Router /api/projects/{pid}/agent/sessions/{sid} [patch]
func (h *PublicHandler) Update(c *gin.Context) {
	scope, ok := h.scope(c, true)
	if !ok {
		return
	}
	var input UpdateSessionRequest
	if !httpapi.Decode(c, &input) {
		return
	}
	switch input.Action {
	case "rename":
		if input.Title == nil {
			send(c, nil, domain.ErrInvalid)
			return
		}
		title := strings.TrimSpace(*input.Title)
		if title == "" || utf8.RuneCountInString(title) > 240 {
			send(c, nil, domain.ErrInvalid)
			return
		}
		input.Title = &title
	case "pin", "unpin", "delete":
		if input.Title != nil {
			send(c, nil, domain.ErrInvalid)
			return
		}
	default:
		send(c, nil, domain.ErrInvalid)
		return
	}
	request := runtimeclient.UpdateSessionRequest{
		ActorId: scope.ActorID.String(), OrgId: scope.OrgID.String(),
		ScopeId: scope.ScopeID.String(), ProjectId: scope.ProjectID.String(),
		Action: runtimeclient.UpdateSessionRequestAction(input.Action), Title: input.Title,
	}
	if input.Action == "delete" {
		sid, valid := httpapi.PathUUID(c, "sid")
		if !valid {
			return
		}
		count, err := h.checkArchive(c.Request.Context(), identityhttp.Principal(c), scope, sid)
		if errors.Is(err, domain.ErrConflict) {
			httpapi.WriteProblem(c, stdhttp.StatusConflict, "session_has_active_run", nil)
			return
		}
		if err != nil {
			send(c, nil, err)
			return
		}
		if count > 0 {
			h.proxy(c, "updateAgentSession", scope, runtimeclient.VerifiedArchiveRequest{UpdateSessionRequest: request, VerifiedOperationCount: count})
			return
		}
	}
	h.proxy(c, "updateAgentSession", scope, request)
}

func isValidExplicitTurnMode(mode string) bool {
	switch mode {
	case "direct-text", "draft", "estimate", "status", "pause",
		"canvas-draft", "canvas-patch", "media-only", "unrestricted":
		return true
	default:
		return false
	}
}

// StartRequest contains the full draft, model manifest and expected execution revision.
type StartRequest struct {
	GoalContract              domain.GoalContract `json:"goal_contract"`
	RequestID                 uuid.UUID           `json:"request_id"`
	ExpectedExecutionRevision int64               `json:"expected_execution_revision"`
	Input                     json.RawMessage     `json:"input" swaggertype:"object"`
	QuotedFrom                *app.QuoteRef       `json:"quoted_from,omitempty"`
	RetryOfRunID              *uuid.UUID          `json:"retry_of_run_id,omitempty"`
	Manifest                  json.RawMessage     `json:"manifest" swaggertype:"object"`
	BudgetMicros              *int64              `json:"budget_micros,omitempty" swaggerignore:"true"` // Legacy clients only.
	CanvasID                  *uuid.UUID          `json:"canvas_id,omitempty"`
}

// Start admits business scope before forwarding an idempotent accepted run.
// @Summary 提交 Agent 创作目标
// @ID createAgentRun
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param body body StartRequest true "创作目标"
// @Success 202 {object} runtimeclient.AcceptedRun
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs [post]
func (h *PublicHandler) Start(c *gin.Context) {
	scope, ok := h.scope(c, true)
	if !ok {
		return
	}
	sid, ok := httpapi.PathUUID(c, "sid")
	if !ok {
		return
	}
	var in StartRequest
	if !decodeConversation(c, &in) {
		return
	}
	var manifest map[string]any
	if in.RequestID == uuid.Nil || in.ExpectedExecutionRevision < 0 || in.ExpectedExecutionRevision > 9007199254740991 || len(in.Input) == 0 || json.Unmarshal(in.Manifest, &manifest) != nil || manifest == nil || in.BudgetMicros != nil && (*in.BudgetMicros <= 0 || *in.BudgetMicros > 1_000_000_000_000) {
		send(c, nil, domain.ErrInvalid)
		return
	}
	if rawTurnMode, hasTurnMode := manifest["turn_mode"]; hasTurnMode {
		mode, ok := rawTurnMode.(string)
		if !ok || !isValidExplicitTurnMode(mode) {
			send(c, nil, domain.ErrInvalid)
			return
		}
	}
	rid := domain.RootRunID(sid, in.RequestID)
	if manifest["workflow"] != nil {
		// Retired workflows can only replay a previously admitted request.
		if h.store == nil {
			send(c, nil, domain.ErrUnavailable)
			return
		}
		authority, err := h.store.ReadAuthority(c.Request.Context(), identityhttp.Principal(c), scope.ProjectID, rid)
		if errors.Is(err, domain.ErrNotFound) || err == nil && authority.SessionID != sid {
			send(c, nil, domain.ErrInvalid)
			return
		}
		if err != nil {
			send(c, nil, err)
			return
		}
	}
	scope.CanvasID = in.CanvasID
	if !h.checkCanvas(c, scope) {
		return
	}
	// Validate private session ownership at the Agent before creating business admission.
	response, err := h.runtime.Request(c.Request.Context(), "getAgentSession", map[string]string{"sid": sid.String()}, scopeQuery(scope), nil, "")
	if err != nil {
		send(c, nil, err)
		return
	}
	if response.StatusCode != 200 {
		// Closing the read-only response cannot change the received result.
		defer func() { _ = response.Body.Close() }()
		data, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
		if json.Valid(data) {
			c.Data(response.StatusCode, "application/json", data)
		} else {
			send(c, nil, domain.ErrUnavailable)
		}
		return
	}
	sessionBytes, readErr := io.ReadAll(io.LimitReader(response.Body, (8<<20)+1))
	_ = response.Body.Close()
	var session runtimeclient.SessionView
	if readErr != nil || len(sessionBytes) > 8<<20 || json.Unmarshal(sessionBytes, &session) != nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	if session.Id != sid.String() || session.ActorId != scope.ActorID.String() || session.OrgId != scope.OrgID.String() || session.ScopeId != scope.ScopeID.String() || session.ProjectId != scope.ProjectID.String() {
		send(c, nil, domain.ErrNotFound)
		return
	}
	if session.CanvasId != nil {
		canvas, err := uuid.Parse(*session.CanvasId)
		if err != nil {
			send(c, nil, domain.ErrUnavailable)
			return
		}
		if in.CanvasID != nil && *in.CanvasID != canvas {
			send(c, nil, domain.ErrConflict)
			return
		}
		scope.CanvasID = &canvas
	} else if in.CanvasID != nil {
		send(c, nil, domain.ErrConflict)
		return
	}
	if !h.checkCanvas(c, scope) {
		return
	}
	goalContract, err := domain.NormalizeGoalContract(in.GoalContract, scope)
	if err != nil {
		send(c, nil, err)
		return
	}
	in.GoalContract = goalContract
	if goalContract.Source != nil {
		if h.canvas == nil {
			send(c, nil, domain.ErrUnavailable)
			return
		}
		if err := h.canvas(c.Request.Context(), identityhttp.Principal(c), scope.ProjectID, goalContract.Source.CanvasID); err != nil {
			send(c, nil, err)
			return
		}
	}
	manifest["goal_contract"] = goalContract
	var pins struct {
		Skills []domain.SkillPin `json:"skills"`
	}
	if json.Unmarshal(in.Manifest, &pins) != nil {
		send(c, nil, domain.ErrInvalid)
		return
	}
	var selection struct {
		ModelKey         string          `json:"model_key"`
		Params           json.RawMessage `json:"params"`
		MaxTokens        int             `json:"max_tokens"`
		MediaPreferences json.RawMessage `json:"media_preferences"`
		Turnaround       json.RawMessage `json:"character_turnaround"`
		ShotProduction   json.RawMessage `json:"shot_production"`
		CreationFlow     json.RawMessage `json:"creation_flow"`
		CreativeBrief    *uuid.UUID      `json:"creative_brief_id"`
	}
	if json.Unmarshal(in.Manifest, &selection) != nil || strings.TrimSpace(selection.ModelKey) == "" {
		send(c, nil, domain.ErrInvalid)
		return
	}
	if selection.MaxTokens == 0 {
		selection.MaxTokens = 8192
	}
	if selection.MaxTokens < 1 || selection.MaxTokens > 65536 {
		send(c, nil, domain.ErrInvalid)
		return
	}
	if len(selection.Params) == 0 {
		selection.Params = json.RawMessage(`{}`)
	}
	var modelParams map[string]json.RawMessage
	if json.Unmarshal(selection.Params, &modelParams) != nil || modelParams == nil {
		send(c, nil, domain.ErrInvalid)
		return
	}
	if h.inputs == nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	sheet, err := app.ReadTurnarounds(selection.Turnaround)
	if err != nil {
		send(c, nil, err)
		return
	}
	if sheet != nil {
		if len(pins.Skills) > 0 || goalContract.Source != nil {
			send(c, nil, domain.ErrInvalid)
			return
		}
		for _, key := range []string{"creation_flow", "shot_production", "creative_brief_id", "canvas_selection", "canvas_references", "shot_field", "script_episode", "script_excerpt", "workflow", "approval_operation_id", "approval_batch_id", "requires_approval", "project_evidence", "domain_package", "skill_names", "builtin_skills", "pipeline_id"} {
			if _, mixed := manifest[key]; mixed {
				send(c, nil, domain.ErrInvalid)
				return
			}
		}
		manifest["character_turnaround"] = selection.Turnaround
	}
	flowSource, err := app.ReadFlowSource(selection.CreationFlow, manifest, scope)
	if err != nil || flowSource != nil && (len(pins.Skills) > 0 || goalContract.Source != nil) {
		send(c, nil, domain.ErrInvalid)
		return
	}
	shots, err := app.ReadShotProduction(selection.ShotProduction, scope)
	if err != nil {
		send(c, nil, err)
		return
	}
	if _, selected := manifest["creative_brief_id"]; selected {
		if selection.CreativeBrief == nil || *selection.CreativeBrief == uuid.Nil || shots != nil || goalContract.Source != nil || manifest["script_excerpt"] != nil || manifest["script_episode"] != nil || manifest["workflow"] != nil {
			send(c, nil, domain.ErrInvalid)
			return
		}
	}
	if shots != nil {
		if len(pins.Skills) > 0 || goalContract.Source != nil {
			send(c, nil, domain.ErrInvalid)
			return
		}
		for _, name := range []string{"canvas_selection", "canvas_references", "shot_field", "script_episode", "script_excerpt", "workflow", "approval_operation_id", "approval_batch_id", "project_evidence", "domain_package", "skill_names", "builtin_skills", "pipeline_id"} {
			if _, mixed := manifest[name]; mixed {
				send(c, nil, domain.ErrInvalid)
				return
			}
		}
		manifest["shot_production"] = shots
	}
	preferences, err := domain.DecodeMediaPreferences(selection.MediaPreferences)
	if err != nil {
		send(c, nil, err)
		return
	}
	if preferences != nil {
		manifest["media_preferences"] = preferences
	}
	frozen, model, err := h.inputs.Prepare(c.Request.Context(), identityhttp.Principal(c), scope.ProjectID, sid, in.Input, in.QuotedFrom, selection.ModelKey)
	if err != nil {
		send(c, nil, err)
		return
	}
	segment, err := app.PinVideoSegment(manifest, frozen.MediaPins, model.ReferenceImages)
	if err != nil {
		send(c, nil, err)
		return
	}
	if segment != nil && (len(pins.Skills) > 0 || goalContract.Source != nil || in.QuotedFrom != nil) {
		send(c, nil, domain.ErrInvalid)
		return
	}
	// A referenced historical shot may have the same number as a different
	// shot on today's canvas. Never infer an edit target from this question.
	quotedShot := frozen.Quote != nil && frozen.Quote.Shot != nil
	if !quotedShot && segment == nil && scope.CanvasID != nil && h.storyboardTargets != nil && in.RetryOfRunID == nil {
		frozen.StoryboardTargets, err = h.storyboardTargets(c.Request.Context(), identityhttp.Principal(c), scope.ProjectID, *scope.CanvasID, frozen.PlainText)
		if err != nil {
			send(c, nil, err)
			return
		}
	}

	var legacyBudget int64
	if in.BudgetMicros != nil {
		legacyBudget = *in.BudgetMicros
	}
	if in.RetryOfRunID != nil {
		if release, ok := manifest["release_id"].(string); !ok || release != model.ReleaseID.String() {
			send(c, nil, domain.ErrConflict)
			return
		}
		if err := h.checkRetrySupport(c.Request.Context(), scope, sid, rid, *in.RetryOfRunID); err != nil {
			send(c, nil, err)
			return
		}
		original, err := h.store.ReadAuthority(c.Request.Context(), identityhttp.Principal(c), scope.ProjectID, *in.RetryOfRunID)
		if err != nil {
			send(c, nil, err)
			return
		}
		if original.SessionID != sid {
			send(c, nil, domain.ErrNotFound)
			return
		}
		if !original.UsesWallet() {
			if original.BudgetMicros <= 0 {
				send(c, nil, domain.ErrBlocked)
				return
			}
			if legacyBudget == 0 || legacyBudget > original.BudgetMicros {
				legacyBudget = original.BudgetMicros
			}
		}
	}
	manifest["release_id"] = model.ReleaseID.String()
	manifest["reference_images"] = model.ReferenceImages
	manifest["supports_pi_tools"] = model.SupportsPiTools
	delete(manifest, "context_window")
	if model.ContextWindow > 0 {
		manifest["context_window"] = model.ContextWindow
	}
	in.Manifest, err = json.Marshal(manifest)
	if err != nil {
		send(c, nil, domain.ErrInvalid)
		return
	}
	modelSelection, marshalErr := json.Marshal(struct {
		ModelKey         string                   `json:"model_key"`
		Params           json.RawMessage          `json:"params"`
		MaxTokens        int                      `json:"max_tokens"`
		ReleaseID        uuid.UUID                `json:"release_id"`
		MediaPreferences *domain.MediaPreferences `json:"media_preferences,omitempty"`
		ShotProduction   *app.ShotProduction      `json:"shot_production,omitempty"`
		FlowSource       *app.FlowSource          `json:"flow_source,omitempty"`
		Turnaround       json.RawMessage          `json:"character_turnaround,omitempty"`
		CreativeBrief    *uuid.UUID               `json:"creative_brief_id,omitempty"`
		MediaPins        app.MediaSelections      `json:"media_pins,omitempty"`
		SourceSegment    *app.VideoSegment        `json:"source_segment,omitempty"`
		Wallet           bool                     `json:"wallet,omitempty"`
	}{selection.ModelKey, selection.Params, selection.MaxTokens, model.ReleaseID, preferences, shots, flowSource, selection.Turnaround, selection.CreativeBrief, frozen.MediaPins, segment, legacyBudget == 0})
	if marshalErr != nil {
		send(c, nil, domain.ErrInvalid)
		return
	}
	hash := domain.ContentHash(in)
	if err = h.store.AdmitRun(c.Request.Context(), domain.Admission{RootRunID: rid, SessionID: sid, SubmissionID: domain.SubmissionID(rid), RequestID: in.RequestID, ContentHash: hash, Scope: scope, BudgetMicros: legacyBudget, GoalContract: in.GoalContract, SkillPins: pins.Skills, ModelSelection: modelSelection}); err != nil {
		send(c, nil, err)
		return
	}
	goal := frozen.Prompt
	if strings.TrimSpace(goal) == "" {
		goal = "请根据已提供的参考素材创作。"
	}
	body := runtimeclient.CreateRunRequest{ActorId: scope.ActorID.String(), OrgId: scope.OrgID.String(), ScopeId: scope.ScopeID.String(), ProjectId: scope.ProjectID.String(), CanvasId: canvasString(scope.CanvasID), RequestId: in.RequestID.String(), ContentHash: hash, ExpectedExecutionRevision: in.ExpectedExecutionRevision, Goal: goal}
	manifestDecoder := json.NewDecoder(bytes.NewReader(in.Manifest))
	manifestDecoder.UseNumber()
	if manifestDecoder.Decode(&body.Manifest) != nil {
		send(c, nil, domain.ErrInvalid)
		return
	}
	// Only server snapshots may constrain a new turn. Never silently reuse
	// history when the current version cannot be established.
	for _, key := range []string{"project_memory", "project_memory_version", "project_evidence_version"} {
		delete(body.Manifest, key)
	}
	if body.Manifest == nil {
		body.Manifest = map[string]any{}
	}
	if h.projectMemory != nil {
		items, version, err := h.projectMemory(c.Request.Context(), scope.ProjectID)
		if err != nil {
			send(c, nil, err)
			return
		}
		body.Manifest["project_memory"] = items
		if version != "" {
			body.Manifest["project_memory_version"] = version
		}
	}
	if h.projectEvidenceVersion != nil {
		version, err := h.projectEvidenceVersion(c.Request.Context(), scope.ProjectID)
		if err != nil {
			send(c, nil, err)
			return
		}
		if version != "" {
			body.Manifest["project_evidence_version"] = version
		}
	}
	if in.RetryOfRunID != nil {
		value := in.RetryOfRunID.String()
		body.RetryOfRunId = &value
	}
	h.proxy(c, "createAgentRun", scope, runtimeclient.AuthorizedRunRequest{CreateRunRequest: body, Input: frozen})
}
func (h *PublicHandler) authority(c *gin.Context) (domain.Authority, bool) {
	if h.store == nil {
		send(c, nil, domain.ErrUnavailable)
		return domain.Authority{}, false
	}
	pid, ok := httpapi.PathUUID(c, "pid")
	if !ok {
		return domain.Authority{}, false
	}
	rid, ok := httpapi.PathUUID(c, "rid")
	if !ok {
		return domain.Authority{}, false
	}
	sid, ok := httpapi.PathUUID(c, "sid")
	if !ok {
		return domain.Authority{}, false
	}
	a, err := h.store.ReadAuthority(c.Request.Context(), identityhttp.Principal(c), pid, rid)
	if err == nil && a.SessionID != sid {
		err = domain.ErrNotFound
	}
	if err != nil {
		send(c, nil, err)
		return a, false
	}
	return a, true
}

// Run reads Agent-owned execution state.
// @Summary 读取 Agent 执行快照
// @ID getAgentRun
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "运行UUID"
// @Success 200 {object} runtimeclient.RunSnapshot
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid} [get]
func (h *PublicHandler) Run(c *gin.Context) {
	a, ok := h.authority(c)
	if ok {
		h.proxy(c, "getAgentRun", a.Scope, nil)
	}
}

// CommandReceipt exposes the durable receipt for an Agent control request.
type CommandReceipt struct {
	Decision       domain.Decision `json:"decision"`
	DeliveryStatus string          `json:"delivery_status"`
}

// Command durably fences business actions before reliable control delivery.
// @Summary 提交 Agent 控制决定
// @ID commandAgentRun
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "运行UUID"
// @Param body body domain.DecisionInput true "控制决定"
// @Success 200 {object} CommandReceipt
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/commands [post]
func (h *PublicHandler) Command(c *gin.Context) {
	a, ok := h.authority(c)
	if !ok {
		return
	}
	var in domain.DecisionInput
	if !httpapi.Decode(c, &in) {
		return
	}
	if (in.Action == "pause" || in.Action == "resume") && (a.Current == nil || a.Current.ContentHash != domain.ContentHash(in)) {
		if err := h.checkPauseSupport(c, a); err != nil {
			send(c, nil, err)
			return
		}
	}
	out, err := h.store.Decide(c.Request.Context(), identityhttp.Principal(c), a.Scope.ProjectID, a.RootRunID, in)
	send(c, CommandReceipt{Decision: out, DeliveryStatus: "pending"}, err)
}

// An approval wait accepts a decision for the original quote. Check ownership
// before persisting controls that this workflow cannot consume.
func (h *PublicHandler) checkPauseSupport(c *gin.Context, a domain.Authority) error {
	view, err := h.readRunControlState(c.Request.Context(), a.Scope, a.RootRunID)
	if errors.Is(err, domain.ErrNotFound) {
		return domain.ErrUnavailable
	}
	if err != nil {
		return err
	}
	if view.approvalManaged() {
		return domain.ErrBlocked
	}
	return nil
}

type runControlState struct {
	RunID     uuid.UUID `json:"root_run_id"`
	SessionID uuid.UUID `json:"session_id"`
	State     struct {
		Status        string `json:"status"`
		WorkflowRunID string `json:"workflow_run_id"`
		ErrorCode     string `json:"error_code"`
		Failure       struct {
			Code string `json:"code"`
		} `json:"failure"`
	} `json:"state"`
}

func (v runControlState) approvalManaged() bool {
	return v.State.WorkflowRunID == "approval:"+v.RunID.String() || v.State.WorkflowRunID == "temporal:"+v.RunID.String()
}

func (h *PublicHandler) readRunControlState(ctx context.Context, scope domain.Scope, rid uuid.UUID) (runControlState, error) {
	var v runControlState
	if h.runtime == nil {
		return v, domain.ErrUnavailable
	}
	response, err := h.runtime.Request(ctx, "getAgentRun", map[string]string{"rid": rid.String()}, scopeQuery(scope), nil, "")
	if err != nil {
		return v, err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode == stdhttp.StatusNotFound {
		return v, domain.ErrNotFound
	}
	if response.StatusCode != stdhttp.StatusOK {
		return v, domain.ErrUnavailable
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 8<<20)).Decode(&v); err != nil || v.RunID != rid {
		return v, domain.ErrUnavailable
	}
	return v, nil
}

func (h *PublicHandler) checkRetrySupport(ctx context.Context, scope domain.Scope, sid, rid, originalID uuid.UUID) error {
	if originalID == uuid.Nil || originalID == rid {
		return domain.ErrInvalid
	}
	// Replaying an already accepted request must still reach AdmitRun and the
	// Node idempotency check, which compare the original frozen request hash.
	existing, err := h.readRunControlState(ctx, scope, rid)
	if err == nil {
		if existing.SessionID != sid {
			return domain.ErrNotFound
		}
		return nil
	}
	if !errors.Is(err, domain.ErrNotFound) {
		return err
	}
	original, err := h.readRunControlState(ctx, scope, originalID)
	if err != nil {
		return err
	}
	if original.SessionID != sid {
		return domain.ErrNotFound
	}
	if original.State.ErrorCode == "execution_outcome_unknown" || original.State.Failure.Code == "execution_outcome_unknown" {
		return domain.ErrBlocked
	}
	if original.State.Status == "" {
		return domain.ErrUnavailable
	}
	if original.approvalManaged() && original.State.Status != "failed" && original.State.Status != "cancelled" {
		return domain.ErrBlocked
	}
	return nil
}

// Events proxies durable SSE and rechecks permission before each event frame.
// @Summary 订阅 Agent 已提交事件
// @ID subscribeAgentEvents
// @Tags Agent
// @Produce text/event-stream
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "运行UUID"
// @Success 200 {string} string
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/events [get]
func (h *PublicHandler) Events(c *gin.Context) {
	a, ok := h.authority(c)
	if !ok {
		return
	}
	if h.runtime == nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	cursor := c.GetHeader("Last-Event-ID")
	if cursor != "" {
		sequence, part, _ := strings.Cut(cursor, ":")
		n, parseErr := strconv.ParseInt(sequence, 10, 64)
		if parseErr != nil || n < 0 || part != "0" || strconv.FormatInt(n, 10) != sequence {
			c.JSON(stdhttp.StatusBadRequest, gin.H{"code": "invalid_cursor"})
			return
		}
	}
	response, err := h.runtime.Request(c.Request.Context(), "subscribeAgentEvents", map[string]string{"rid": a.RootRunID.String()}, scopeQuery(a.Scope), nil, cursor)
	if err != nil {
		send(c, nil, err)
		return
	}
	// Closing the read-only response cannot change the received result.
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != 200 {
		data, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
		if json.Valid(data) {
			c.Data(response.StatusCode, "application/json", data)
		} else {
			send(c, nil, domain.ErrUnavailable)
		}
		return
	}
	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-store, no-transform")
	c.Header("X-Accel-Buffering", "no")
	scanner := bufio.NewScanner(response.Body)
	scanner.Buffer(make([]byte, 4096), 8<<20)
	var frame strings.Builder
	var frameEvent string
	var lastAuthCheck time.Time
	authCheckInterval := h.sseAuthCheckInterval
	if authCheckInterval <= 0 {
		authCheckInterval = defaultSSEAuthCheckPeriod
	}
	requiresImmediateAuthCheck := func(ev string) bool {
		return ev == "run.completed" ||
			ev == "run.failed" ||
			ev == "run.cancelled" ||
			strings.HasPrefix(ev, "approval.") ||
			strings.HasPrefix(ev, "interaction.")
	}
	for scanner.Scan() {
		line := scanner.Text()
		if frame.Len()+len(line)+1 > 1<<20 {
			return
		}
		if strings.HasPrefix(line, "event:") {
			frameEvent = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		}
		frame.WriteString(line)
		frame.WriteByte('\n')
		if line != "" {
			continue
		}
		if lastAuthCheck.IsZero() || requiresImmediateAuthCheck(frameEvent) || time.Since(lastAuthCheck) >= authCheckInterval {
			if _, err := h.store.ReadAuthority(c.Request.Context(), identityhttp.Principal(c), a.Scope.ProjectID, a.RootRunID); err != nil {
				return
			}
			lastAuthCheck = time.Now()
		}
		if h.evidenceCurrent != nil {
			current, readErr := h.evidenceCurrent(c.Request.Context(), a.Scope, a.SessionID, a.RootRunID)
			if readErr != nil || !current {
				return
			}
		}
		if _, err = fmt.Fprint(c.Writer, frame.String()); err != nil {
			return
		}
		c.Writer.Flush()
		frame.Reset()
		frameEvent = ""
	}
}

// AgentMemoryPreference represents a caller-owned personal or project Agent preference.
type AgentMemoryPreference struct {
	ID          string `json:"id"`
	Scope       string `json:"scope"`
	ProjectID   string `json:"project_id,omitempty"`
	PrefKey     string `json:"pref_key"`
	PrefValue   string `json:"pref_value"`
	SourceRunID string `json:"source_run_id,omitempty"`
	UpdatedAt   string `json:"updated_at"`
}

// AgentMemoryPreferencesResponse lists global and project-scoped personal preferences.
type AgentMemoryPreferencesResponse struct {
	ActorPreferences   []AgentMemoryPreference `json:"actor_preferences"`
	ProjectPreferences []AgentMemoryPreference `json:"project_preferences"`
}

// UpsertMemoryPreferenceResponse returns the created or updated personal preference.
type UpsertMemoryPreferenceResponse struct {
	Preference AgentMemoryPreference `json:"preference"`
}

// DeleteMemoryPreferenceResponse confirms soft deletion of a personal preference.
type DeleteMemoryPreferenceResponse struct {
	Deleted bool   `json:"deleted"`
	ID      string `json:"id"`
}

// ListMemoryPreferences lists the caller's global and project-scoped personal Agent preferences.
// @Summary 读取个人记忆与偏好列表
// @ID listAgentMemoryPreferences
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Success 200 {object} AgentMemoryPreferencesResponse
// @Router /api/projects/{pid}/agent/memory/preferences [get]
func (h *PublicHandler) ListMemoryPreferences(c *gin.Context) {
	scope, ok := h.scope(c, false)
	if !ok {
		return
	}
	h.proxy(c, "listAgentMemoryPreferences", scope, nil)
}

// UpsertMemoryPreference creates or updates a caller-owned personal Agent preference.
// @Summary 新增或更新个人偏好
// @ID upsertAgentMemoryPreference
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param body body runtimeclient.UpsertMemoryPreferenceRequest true "偏好内容"
// @Success 200 {object} UpsertMemoryPreferenceResponse
// @Router /api/projects/{pid}/agent/memory/preferences [put]
func (h *PublicHandler) UpsertMemoryPreference(c *gin.Context) {
	scope, ok := h.scope(c, false)
	if !ok {
		return
	}
	var in runtimeclient.UpsertMemoryPreferenceRequest
	if !httpapi.Decode(c, &in) {
		return
	}
	in.Scope = strings.TrimSpace(in.Scope)
	in.PrefKey = strings.TrimSpace(in.PrefKey)
	in.PrefValue = strings.TrimSpace(in.PrefValue)
	if in.SourceRunID != "" {
		send(c, nil, domain.ErrInvalid)
		return
	}
	if in.ExpectedID != "" || in.ExpectedUpdatedAt != "" {
		if _, err := uuid.Parse(in.ExpectedID); err != nil || in.CreateOnly || !validPreferenceTime(in.ExpectedUpdatedAt) {
			send(c, nil, domain.ErrInvalid)
			return
		}
	}
	if (in.Scope != "actor" && in.Scope != "project") || in.PrefKey == "" || utf8.RuneCountInString(in.PrefKey) > 64 || in.PrefValue == "" || utf8.RuneCountInString(in.PrefValue) > 500 {
		send(c, nil, domain.ErrInvalid)
		return
	}
	h.proxy(c, "upsertAgentMemoryPreference", scope, in)
}

func validPreferenceTime(v string) bool {
	_, err := time.Parse(time.RFC3339Nano, v)
	return err == nil
}

// DeleteMemoryPreference soft-deletes a caller-owned personal Agent preference.
// @Summary 删除（遗忘）个人偏好
// @ID deleteAgentMemoryPreference
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param prefId path string true "偏好UUID"
// @Param expected_updated_at query string false "原偏好回执时间"
// @Success 200 {object} DeleteMemoryPreferenceResponse
// @Router /api/projects/{pid}/agent/memory/preferences/{prefId} [delete]
func (h *PublicHandler) DeleteMemoryPreference(c *gin.Context) {
	scope, ok := h.scope(c, false)
	if !ok {
		return
	}
	if _, ok := httpapi.PathUUID(c, "prefId"); !ok {
		return
	}
	h.proxy(c, "deleteAgentMemoryPreference", scope, nil)
}
