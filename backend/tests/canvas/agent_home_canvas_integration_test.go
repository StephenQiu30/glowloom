package canvas_test

import (
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	workspacewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/workspace"
)

func TestIndependentCanvasAgentHomePersonalRegistration(t *testing.T) {
	if os.Getenv("GLOWLOOM_TEST_CANVAS_AUTHORITY_DB_DSN") == "" || os.Getenv("GLOWLOOM_TEST_CANVAS_REDIS_URL") == "" {
		t.Skip("set isolated Canvas authority and Redis fixtures")
	}
	ctx := t.Context()
	db, lifecycle := independentCanvasLifecycle(t)
	owner := canvasDB(t, "GLOWLOOM_TEST_CANVAS_AUTHORITY_DB_DSN")
	_, _, actor := canvasAccessFixture(t, owner, "http://127.0.0.1:1122")
	projects := workspacewire.ProvideWorkspaceLifecycleStore(owner).WithCreationCanvasCheck(lifecycle.HasDocument)
	container, err := projects.EnsureIndependentCreation(ctx, actor)
	require.NoError(t, err)
	require.Equal(t, uuid.Nil, container.CanvasID)
	boundary := agentwire.NewBoundary(owner, nil).WithCanvasBindings(lifecycle)
	request := uuid.New()
	doc, err := boundary.CreatePersonalCanvas(ctx, actor, container.ID, request, "潮汐邮局")
	require.NoError(t, err)
	require.NotNil(t, doc)
	require.NoError(t, boundary.CheckCanvas(ctx, actor, container.ID, *doc))
	replay, err := boundary.CreatePersonalCanvas(ctx, actor, container.ID, request, "潮汐邮局")
	require.NoError(t, err)
	require.Equal(t, doc, replay)
	bound, err := projects.EnsureIndependentCreation(ctx, actor)
	require.NoError(t, err)
	require.NotEqual(t, uuid.Nil, bound.CanvasID)
	require.NotEqual(t, *doc, bound.CanvasID)
	next, err := boundary.CreatePersonalCanvas(ctx, actor, container.ID, uuid.New(), "第二次创作")
	require.NoError(t, err)
	require.NotNil(t, next)
	require.NotEqual(t, *doc, *next)
	require.NotEqual(t, bound.CanvasID, *next)
	other := actor
	other.ID = uuid.New()
	denied, err := boundary.CreatePersonalCanvas(ctx, other, container.ID, uuid.New(), "越权")
	require.Error(t, err)
	require.Nil(t, denied)

	var n int
	require.NoError(t, db.Raw("SELECT count(*) FROM canvas.document WHERE project_id=? AND NOT is_delete", container.ID).Scan(&n).Error)
	require.Equal(t, 3, n) // One registration root and two distinct conversations.
}
