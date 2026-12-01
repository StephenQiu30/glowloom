package workspace_test

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	workspacewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/workspace"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	workspacehttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

func knowledgeRouter(db *gorm.DB, actor identity.Principal) *gin.Engine {
	r := gin.New()
	r.Use(httpapi.Middleware(workspaceTestOrigin))
	api := r.Group("/api", func(c *gin.Context) { c.Set("principal", actor); c.Next() })
	workspacehttp.RegisterProjectKnowledge(api, workspacewire.NewProjectKnowledge(db))
	return r
}

func TestProjectKnowledgeSearchAndResolve(t *testing.T) {
	ctx, db := workspaceMigrationDB(t)
	org := insertWorkspaceOrganization(ctx, t, db)
	editor := workspaceTeamActor(t, db, insertWorkspaceActor(ctx, t, db, org))
	member := insertWorkspaceActor(ctx, t, db, org)
	var team uuid.UUID
	require.NoError(t, db.Raw("SELECT team_id FROM workspace.creation_scope WHERE id=?", editor.ScopeID).Row().Scan(&team))
	lifecycleFixtureSQL(t, db, "INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,'member','active',now(),'invited')", team, member.ID)
	member.ScopeID = editor.ScopeID
	project := uuid.MustParse(insertWorkspaceProject(ctx, t, db, editor, "16:9", "realistic", nil))
	_, foreign := lifecycleActorProject(ctx, t, db)
	insertNode := func(project uuid.UUID) uuid.UUID {
		t.Helper()
		canvas, node := uuid.New(), uuid.New()
		lifecycleFixtureSQL(t, db, "INSERT INTO canvas.document(id,project_id,name) VALUES(?,?,'道具')", canvas, project)
		lifecycleFixtureSQL(t, db, "INSERT INTO canvas.node(id,document_id,node_type,title,x,y,config) VALUES(?,?,'text','戒指交接',0,0,'{\"text\":\"姐姐把戒指还给弟弟。\"}')", node, canvas)
		return node
	}
	id, otherID := insertNode(project), insertNode(foreign)
	r := knowledgeRouter(db, member)
	call := func(pid uuid.UUID, method string, input any, status int) evidence.Result {
		t.Helper()
		raw, err := json.Marshal(input)
		require.NoError(t, err)
		reply := projectHTTPRequest(ctx, r, http.MethodPost, "/api/projects/"+pid.String()+"/knowledge/"+method, uuid.NewString(), raw)
		require.Equal(t, status, reply.Code, reply.Body.String())
		var result evidence.Result
		if status == http.StatusOK {
			require.NoError(t, json.Unmarshal(reply.Body.Bytes(), &result))
			require.NotNil(t, result.Items)
		} else {
			require.NotContains(t, reply.Body.String(), "姐姐")
		}
		return result
	}
	q := evidence.Query{Text: "戒指交接", Kinds: []string{"canvas_node"}}
	// Exercise both routes with the public API role, including its session locks.
	require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SET LOCAL ROLE glowloom_app").Error; err != nil {
			return err
		}
		r = knowledgeRouter(tx, member)
		result := call(project, "search", q, http.StatusOK)
		require.Len(t, result.Items, 1)
		require.Equal(t, result.Items, call(project, "resolve-citation", result.Items[0].Reference, http.StatusOK).Items)
		return nil
	}))
	r = knowledgeRouter(db, member)
	hit := call(project, "search", q, 200)
	require.Equal(t, "lexical", hit.RetrievalMode)
	require.Len(t, hit.Items, 1)
	ref := hit.Items[0].Reference
	require.Equal(t, id, ref.ID)
	require.NotEmpty(t, ref.Version)
	resolve := func(ref evidence.Reference) evidence.Result { return call(project, "resolve-citation", ref, 200) }
	require.Equal(t, hit.Items, resolve(ref).Items)
	call(project, "resolve-citation", evidence.Reference{Kind: ref.Kind, ID: id}, 422)
	call(project, "search", map[string]string{"query": "戒指", "project_id": foreign.String()}, 422)
	call(project, "search", evidence.Query{Text: " "}, 422)
	call(foreign, "search", q, 404)
	foreignRef := ref
	foreignRef.ID = otherID
	require.Equal(t, "unavailable", resolve(foreignRef).Status)
	require.Equal(t, "no_match", call(project, "search", evidence.Query{Text: otherID.String()}, 200).Status)
	lifecycleFixtureSQL(t, db, "UPDATE canvas.node SET title='新版道具',content_version=content_version+1 WHERE id=?", id)
	stale := resolve(ref)
	require.Equal(t, "changed", stale.Status)
	require.Empty(t, stale.Items)
	lifecycleFixtureSQL(t, db, "UPDATE canvas.node SET is_delete=true WHERE id=?", id)
	withdrawn := resolve(ref)
	require.Equal(t, "unavailable", withdrawn.Status)
	require.Empty(t, withdrawn.Items)
	lifecycleFixtureSQL(t, db, "UPDATE workspace.team_member SET status='removed' WHERE team_id=? AND user_id=?", team, member.ID)
	call(project, "search", q, 404)
	call(project, "resolve-citation", ref, 404)
}
