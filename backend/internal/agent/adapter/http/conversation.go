package http

import (
	"context"
	"encoding/json"
	"io"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// RunPage includes the chronological order only when requested. Entries carry
// identities only. Each owner still checks authority on its own detail reads.
type RunPage struct {
	Items      []runtimeclient.RunSummary `json:"items" binding:"required"`
	Timeline   []ConversationEntry        `json:"timeline,omitempty"`
	NextCursor string                     `json:"next_cursor,omitempty"`
}

// ConversationEntry references one public run or a confirmed direct operation.
type ConversationEntry struct {
	ID        uuid.UUID `json:"id" binding:"required"`
	Kind      string    `json:"kind" binding:"required" enums:"agent,image,video,audio,music,avatar,motion"`
	CreatedAt string    `json:"created_at" binding:"required"`
}

// AttachOperationInput supplies only receipt identity and optional destination.
type AttachOperationInput struct {
	OperationID uuid.UUID  `json:"operation_id" binding:"required"`
	SessionID   *uuid.UUID `json:"session_id,omitempty"`
}

// WithConversationOperation binds execution's authoritative receipt reader.
func (h *PublicHandler) WithConversationOperation(read func(context.Context, domain.Scope, uuid.UUID) (app.ConversationOperation, error)) *PublicHandler {
	h.operationReceipt = read
	return h
}

// WithConversationSettlement checks only receipts that belong to this private session.
func (h *PublicHandler) WithConversationSettlement(check func(context.Context, domain.Scope, []uuid.UUID) (bool, error)) *PublicHandler {
	h.operationsSettled = check
	return h
}

// Direct task status belongs to execution. The Agent checks the append-only
// membership count again under the session lock before recording an archive.
func (h *PublicHandler) checkArchive(ctx context.Context, actor identity.Principal, scope domain.Scope, sid uuid.UUID) (int, error) {
	if h.unresolved != nil {
		ids, err := h.unresolved.UnresolvedConversationRuns(ctx, actor, scope.ProjectID, sid)
		if err != nil {
			return 0, err
		}
		if len(ids) > 0 {
			return 0, domain.ErrConflict
		}
	}
	if h.operationsSettled == nil {
		return 0, nil
	}
	query := scopeQuery(scope)
	count := 0
	last := ""
	for {
		response, err := h.runtime.Request(ctx, "listSessionOperationIDs", map[string]string{"sid": sid.String()}, query, nil, "")
		if err != nil {
			return 0, domain.ErrUnavailable
		}
		var page struct {
			Items []uuid.UUID `json:"items"`
			Next  string      `json:"next_cursor"`
		}
		err = json.NewDecoder(io.LimitReader(response.Body, 16<<10)).Decode(&page)
		_ = response.Body.Close()
		if response.StatusCode == http.StatusNotFound {
			return 0, domain.ErrNotFound
		}
		if err != nil || response.StatusCode != http.StatusOK || page.Items == nil || len(page.Items) > 100 {
			return 0, domain.ErrUnavailable
		}
		for _, id := range page.Items {
			if id == uuid.Nil || id.String() <= last {
				return 0, domain.ErrUnavailable
			}
			last = id.String()
		}
		if len(page.Items) > 0 {
			settled, err := h.operationsSettled(ctx, scope, page.Items)
			if err != nil {
				return 0, err
			}
			if !settled {
				return 0, domain.ErrConflict
			}
			count += len(page.Items)
		}
		if page.Next == "" {
			return count, nil
		}
		if len(page.Items) == 0 || page.Next != last {
			return 0, domain.ErrUnavailable
		}
		query.Set("cursor", last)
	}
}

// AttachOperation records a verified creation in one private timeline.
// @Summary 将本人已受理的直接生成任务关联至对话
// @ID attachAgentOperation
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param input body AttachOperationInput true "生成回执"
// @Success 200 {object} runtimeclient.SessionView
// @Router /api/projects/{pid}/agent/conversation-operations [post]
func (h *PublicHandler) AttachOperation(c *gin.Context) {
	scope, ok := h.scope(c, true)
	if !ok {
		return
	}
	var input AttachOperationInput
	if !httpapi.Decode(c, &input) {
		return
	}
	if input.OperationID == uuid.Nil || (input.SessionID != nil && *input.SessionID == uuid.Nil) {
		send(c, nil, domain.ErrInvalid)
		return
	}
	if h.operationReceipt == nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	receipt, err := h.operationReceipt(c.Request.Context(), scope, input.OperationID)
	if err != nil {
		send(c, nil, err)
		return
	}
	request := runtimeclient.AttachOperationRequest{
		ActorID: scope.ActorID.String(), OrgID: scope.OrgID.String(), ScopeID: scope.ScopeID.String(), ProjectID: scope.ProjectID.String(),
		OperationID: input.OperationID.String(), CreationType: receipt.CreationType, AcceptedAt: receipt.AcceptedAt.UTC(), Title: receipt.Title,
	}
	if input.SessionID != nil {
		request.SessionID = input.SessionID.String()
	}
	h.proxy(c, "attachAgentOperation", scope, request)
}

// AcceptedRun is the durable response to an accepted creative input.
type AcceptedRun = runtimeclient.AcceptedRun

// CurrentSubmission exposes the current accepted input and unresolved attempts.
type CurrentSubmission = runtimeclient.CurrentSubmission

// MessagePage is one cursor page of committed public messages.
type MessagePage = runtimeclient.MessagePage

// PublicMessage is an authorized logical message exposed by the runtime.
type PublicMessage = runtimeclient.PublicMessage

// WithControlStatus injects the reader for durable control and delivery receipts.
func (h *PublicHandler) WithControlStatus(reader app.ControlStatusReader) *PublicHandler {
	h.controls = reader
	return h
}

// WithConversationInputs injects current draft, source, quote and model authorization.
func (h *PublicHandler) WithConversationInputs(inputs app.ConversationInputFreezer) *PublicHandler {
	h.inputs = inputs
	return h
}

// WithStoryboardTargets freezes ordinary canvas shot references at submission.
func (h *PublicHandler) WithStoryboardTargets(read func(context.Context, identity.Principal, uuid.UUID, uuid.UUID, string) ([]app.StoryboardTarget, error)) *PublicHandler {
	h.storyboardTargets = read
	return h
}

// WithConversationHistory injects current source checks for historical conversation reads.
func (h *PublicHandler) WithConversationHistory(history app.ConversationHistoryReader, unresolved app.UnresolvedConversationReader) *PublicHandler {
	h.history = history
	h.unresolved = unresolved
	return h
}

// ControlStatus reads Go's durable decision even while Agent is unavailable.
// @Summary 读取 Agent 控制决定与投递回执
// @ID getAgentControlStatus
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "运行UUID"
// @Param request_id query string false "原控制请求UUID"
// @Success 200 {object} app.ControlStatus
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/commands/current [get]
func (h *PublicHandler) ControlStatus(c *gin.Context) {
	a, ok := h.authority(c)
	if !ok {
		return
	}
	var requestID *uuid.UUID
	if value := c.Query("request_id"); value != "" {
		parsed, err := uuid.Parse(value)
		if err != nil {
			send(c, nil, domain.ErrInvalid)
			return
		}
		requestID = &parsed
	}
	if h.controls == nil {
		if a.Current != nil {
			send(c, nil, domain.ErrUnavailable)
			return
		}
		send(c, app.ControlStatus{AuthorizationRevision: a.AuthorizationRevision}, nil)
		return
	}
	out, err := h.controls.ReadControlStatus(c.Request.Context(), identityhttp.Principal(c), a.Scope.ProjectID, a.SessionID, a.RootRunID, requestID)
	send(c, out, err)
}

// Runs lists bounded history without exposing another creator's sessions.
// @Summary 分页读取 Agent 会话全部尝试摘要
// @ID listAgentRuns
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param limit query int false "页大小，默认20，最大50"
// @Param cursor query string false "历史游标"
// @Param include_operations query bool false "包含已受理的直接生成记录"
// @Success 200 {object} RunPage
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs [get]
func (h *PublicHandler) Runs(c *gin.Context) {
	s, ok := h.scope(c, false)
	if ok {
		h.proxy(c, "listAgentRuns", s, nil)
	}
}

// Submission recovers the original durable admission.
// @Summary 找回 Agent 原输入受理回执
// @ID getAgentSubmission
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param requestId path string true "原请求UUID"
// @Success 200 {object} runtimeclient.AcceptedRun
// @Router /api/projects/{pid}/agent/sessions/{sid}/submissions/{requestId} [get]
func (h *PublicHandler) Submission(c *gin.Context) {
	s, ok := h.scope(c, false)
	if ok {
		h.proxy(c, "getAgentSubmission", s, nil)
	}
}

// CurrentSubmission discovers accepted input after page-memory recovery keys were lost.
// @Summary 发现 Agent 当前已受理输入
// @ID getCurrentAgentSubmission
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Success 200 {object} runtimeclient.CurrentSubmission
// @Router /api/projects/{pid}/agent/sessions/{sid}/submissions/current [get]
func (h *PublicHandler) CurrentSubmission(c *gin.Context) {
	s, ok := h.scope(c, false)
	if ok {
		h.proxy(c, "getCurrentAgentSubmission", s, nil)
	}
}

// Messages reads an older page at a fixed committed watermark.
// @Summary 分页读取 Agent 公开消息
// @ID listAgentMessages
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "运行UUID"
// @Param limit query int false "页大小，默认20，最大100"
// @Param before query string false "消息游标"
// @Param through query string true "快照截止游标"
// @Success 200 {object} runtimeclient.MessagePage
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/messages [get]
func (h *PublicHandler) Messages(c *gin.Context) {
	a, ok := h.authority(c)
	if ok {
		h.proxy(c, "listAgentMessages", a.Scope, nil)
	}
}

// Message returns a whole authorized logical message for quoting.
// @Summary 读取 Agent 公开消息引用原文
// @ID getAgentMessage
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "运行UUID"
// @Param messageId path string true "消息身份"
// @Success 200 {object} runtimeclient.PublicMessage
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/messages/{messageId} [get]
func (h *PublicHandler) Message(c *gin.Context) {
	a, ok := h.authority(c)
	if ok {
		h.proxy(c, "getAgentMessage", a.Scope, nil)
	}
}
