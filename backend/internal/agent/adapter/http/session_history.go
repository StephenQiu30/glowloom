package http

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// AgentHistoryItem is a navigation receipt. Messages, execution snapshots and
// references are only available through the authorized project endpoints.
type AgentHistoryItem struct {
	ID               string `json:"id" binding:"required"`
	ProjectID        string `json:"project_id" binding:"required"`
	Title            string `json:"title" binding:"required"`
	Pinned           bool   `json:"pinned" binding:"required"`
	Writable         bool   `json:"writable" binding:"required"`
	IndependentMedia bool   `json:"independent_media" binding:"required"`
	CanvasID         string `json:"canvas_id,omitempty"`
}

// AgentHistoryPage is private to the authenticated actor and selected scope.
type AgentHistoryPage struct {
	ActorID    string             `json:"actor_id" binding:"required"`
	ScopeID    string             `json:"scope_id" binding:"required"`
	Items      []AgentHistoryItem `json:"items" binding:"required"`
	NextCursor string             `json:"next_cursor,omitempty"`
}

type historyProjectReader func(context.Context, identity.Principal, []uuid.UUID) (map[uuid.UUID]app.HistoryProject, error)

// WithHistoryProjects injects the workspace owner's read and write checks.
func (h *PublicHandler) WithHistoryProjects(read historyProjectReader) *PublicHandler {
	h.historyProjects = read
	return h
}

// ListHistory reads the current actor's conversations across the selected space.
// @Summary 当前空间我的对话历史
// @ID listAgentHistory
// @Tags Agent
// @Produce json
// @Param limit query int false "页大小，默认20，最大50" minimum(1) maximum(50)
// @Param cursor query string false "历史游标"
// @Success 200 {object} AgentHistoryPage
// @Router /api/agent/history [get]
func (h *PublicHandler) ListHistory(c *gin.Context) {
	actor := identityhttp.Principal(c)
	if h.runtime == nil || h.historyProjects == nil || actor.ID == uuid.Nil || actor.OrgID == uuid.Nil || actor.ScopeID == uuid.Nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	limit := 20
	cursor := ""
	for field, values := range c.Request.URL.Query() {
		if len(values) != 1 {
			send(c, nil, domain.ErrInvalid)
			return
		}
		switch field {
		case "limit":
			n, err := strconv.Atoi(values[0])
			if err != nil || n < 1 || n > 50 {
				send(c, nil, domain.ErrInvalid)
				return
			}
			limit = n
		case "cursor":
			id, err := uuid.Parse(values[0])
			if err != nil || id == uuid.Nil {
				send(c, nil, domain.ErrInvalid)
				return
			}
			cursor = id.String()
		default:
			send(c, nil, domain.ErrInvalid)
			return
		}
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	page, err := h.spaceHistory(ctx, actor, limit, cursor)
	send(c, page, err)
}

// Filtering a deleted or moved project must not hide subsequent conversations.
// Only a visible ID can become a public cursor. No transaction spans an RPC.
func (h *PublicHandler) spaceHistory(ctx context.Context, actor identity.Principal, limit int, cursor string) (AgentHistoryPage, error) {
	page := AgentHistoryPage{ActorID: actor.ID.String(), ScopeID: actor.ScopeID.String(), Items: make([]AgentHistoryItem, 0, limit)}
	seen := map[string]bool{cursor: true}
	for {
		rows, next, err := h.historyBatch(ctx, actor, min(limit+1, 50), cursor)
		if err != nil {
			return AgentHistoryPage{}, err
		}
		if next != "" && seen[next] {
			return AgentHistoryPage{}, domain.ErrUnavailable
		}
		ids := make([]uuid.UUID, 0, len(rows))
		for _, row := range rows {
			pid, err := uuid.Parse(row.ProjectId)
			if err != nil || pid == uuid.Nil || row.ActorId != page.ActorID || row.ScopeId != page.ScopeID || row.OrgId != actor.OrgID.String() || uuid.Validate(row.Id) != nil || row.Id == uuid.Nil.String() {
				return AgentHistoryPage{}, domain.ErrUnavailable
			}
			ids = append(ids, pid)
		}
		projects, err := h.historyProjects(ctx, actor, ids)
		if err != nil {
			return AgentHistoryPage{}, err
		}
		for i, row := range rows {
			project, ok := projects[ids[i]]
			if !ok {
				continue
			}
			if len(page.Items) == limit {
				page.NextCursor = page.Items[limit-1].ID
				return page, nil
			}
			item := AgentHistoryItem{ID: row.Id, ProjectID: ids[i].String(), Title: row.Title, Pinned: row.Pinned != nil && *row.Pinned, Writable: project.Writable, IndependentMedia: project.IndependentMedia}
			// Home canvas sessions share the media container, but each owns a
			// separate canvas binding. Project conversations keep their project route.
			if (project.IndependentCanvas || project.IndependentMedia) && row.CanvasId != nil {
				id, err := uuid.Parse(*row.CanvasId)
				if err != nil || id == uuid.Nil {
					return AgentHistoryPage{}, domain.ErrUnavailable
				}
				item.CanvasID = id.String()
			}
			page.Items = append(page.Items, item)
		}
		if next == "" {
			return page, nil
		}
		seen[next] = true
		cursor = next
	}
}

func (h *PublicHandler) historyBatch(ctx context.Context, actor identity.Principal, limit int, cursor string) ([]runtimeclient.SessionView, string, error) {
	q := url.Values{"actor_id": {actor.ID.String()}, "org_id": {actor.OrgID.String()}, "scope_id": {actor.ScopeID.String()}, "limit": {strconv.Itoa(limit)}}
	if cursor != "" {
		q.Set("cursor", cursor)
	}
	response, err := h.runtime.Request(ctx, "listAgentHistory", nil, q, nil, "")
	if err != nil || response == nil || response.Body == nil {
		return nil, "", domain.ErrUnavailable
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode == http.StatusBadRequest || response.StatusCode == http.StatusUnprocessableEntity {
		return nil, "", domain.ErrInvalid
	}
	if response.StatusCode != http.StatusOK {
		return nil, "", domain.ErrUnavailable
	}
	var batch runtimeclient.SessionPage
	data, err := io.ReadAll(io.LimitReader(response.Body, (1<<20)+1))
	if err != nil || len(data) > 1<<20 || json.Unmarshal(data, &batch) != nil || batch.Items == nil || len(batch.Items) > limit {
		return nil, "", domain.ErrUnavailable
	}
	if batch.NextCursor == nil {
		return batch.Items, "", nil
	}
	if len(batch.Items) == 0 || *batch.NextCursor != batch.Items[len(batch.Items)-1].Id {
		return nil, "", domain.ErrUnavailable
	}
	return batch.Items, *batch.NextCursor, nil
}
