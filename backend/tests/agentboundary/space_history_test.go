package agentboundary_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

// Synthetic operation receipts avoid any model calls. Session storage, the
// signed-in scope checks, project visibility and both HTTP boundaries are real.
func TestMyConversationHistoryAcrossProjects(t *testing.T) {
	env := boundaryEnvironment(t)
	actor, project := agentfixture.CreationProject(t, env.db)
	other, _ := agentfixture.CreationProject(t, env.db)
	home := uuid.New()
	require.NoError(t, env.db.Table("workspace.project").Create(map[string]any{
		"id": home, "owner_id": actor.ID, "owner_scope_id": actor.ScopeID, "org_id": actor.OrgID,
		"name": "测试独立创作", "independent_media": true, "aspect_ratio": "16:9", "style_type": "realistic",
	}).Error)
	boundary := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), nil)
	token, businessToken := uuid.NewString(), uuid.NewString()
	businessRouter := gin.New()
	boundary.BusinessHandler(businessToken).Register(businessRouter)
	business := httptest.NewServer(businessRouter)
	t.Cleanup(business.Close)
	runtime, err := runtimeclient.New(env.start(t, business.URL, token, businessToken), token)
	require.NoError(t, err)
	router := gin.New()
	api := router.Group("/api", func(c *gin.Context) {
		viewer := actor
		switch c.GetHeader("X-Fixture-Viewer") {
		case "other":
			viewer = other
		case "revoked":
			viewer.SessionID = uuid.New()
		}
		c.Set("principal", viewer)
	})
	agenthttp.NewPublicHandler(boundary.Store, boundary.Store, runtime).WithHistoryProjects(boundary.HistoryProjects).
		WithConversationOperation(func(_ context.Context, s domain.Scope, _ uuid.UUID) (app.ConversationOperation, error) {
			at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
			if s.ProjectID == project {
				at = at.Add(time.Microsecond)
			}
			return app.ConversationOperation{CreationType: "image", AcceptedAt: at, Title: s.ProjectID.String()}, nil
		}).Register(api)
	public := httptest.NewServer(router)
	t.Cleanup(public.Close)
	client := public.Client()
	path := func(pid uuid.UUID) string { return public.URL + "/api/projects/" + pid.String() + "/agent" }
	add := func(pid uuid.UUID) runtimeclient.SessionView {
		var session runtimeclient.SessionView
		decode(t, requestJSON(t, client, "POST", path(pid)+"/conversation-operations", map[string]any{"operation_id": uuid.New()}, nil, http.StatusOK), &session)
		return session
	}
	endpoint := public.URL + "/api/agent/history"
	read := func(cursor, viewer string) agenthttp.AgentHistoryPage {
		dest := endpoint + "?limit=1"
		if cursor != "" {
			dest += "&cursor=" + cursor
		}
		var page agenthttp.AgentHistoryPage
		decode(t, requestJSON(t, client, "GET", dest, nil, map[string]string{"X-Fixture-Viewer": viewer}, 200), &page)
		return page
	}
	a, b := add(project), add(home)
	page := read("", "")
	require.Len(t, page.Items, 1)
	require.Equal(t, a.Id, page.Items[0].ID)
	require.True(t, page.Items[0].Writable)
	require.False(t, page.Items[0].IndependentMedia)
	require.Equal(t, a.Id, page.NextCursor)
	next := read(page.NextCursor, "")
	require.Len(t, next.Items, 1)
	require.Equal(t, b.Id, next.Items[0].ID)
	require.True(t, next.Items[0].IndependentMedia)
	require.Empty(t, next.NextCursor)
	require.Empty(t, read("", "other").Items)
	requestJSON(t, client, "GET", endpoint, nil, map[string]string{"X-Fixture-Viewer": "revoked"}, http.StatusUnauthorized)
	var session runtimeclient.SessionView
	decode(t, requestJSON(t, client, "GET", path(project)+"/sessions/"+a.Id, nil, nil, 200), &session)
	require.Equal(t, project.String(), session.ProjectId)
	require.NoError(t, env.db.Table("workspace.project").Where("id = ?", project).Updates(map[string]any{"status": "archived", "archived_at": time.Now()}).Error)
	archived := read("", "")
	require.Len(t, archived.Items, 1)
	require.False(t, archived.Items[0].Writable)
	require.NoError(t, env.db.Table("workspace.project").Where("id = ?", project).Updates(map[string]any{"is_delete": true, "delete_time": time.Now(), "purge_after": time.Now().Add(24 * time.Hour)}).Error)
	visible := read("", "")
	require.Len(t, visible.Items, 1)
	require.Equal(t, b.Id, visible.Items[0].ID)
	require.Empty(t, visible.NextCursor)
}
