package script_test

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	agent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	agentdomain "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	canvaspg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	scriptpg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	workspacepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
)

func TestAgentEpisodePlanPinsFormalEpisodeAndConfirmedReferences(t *testing.T) {
	db, owner := scriptTestDB(t)
	actor, project := scriptActorProject(t, owner)
	ctx := t.Context()
	canvasID := uuid.New()
	require.NoError(t, owner.Exec("INSERT INTO canvas.document(id,project_id,name) VALUES (?,?,'Episode plan')", canvasID, project).Error)
	require.NoError(t, owner.Exec("UPDATE workspace.project SET initial_canvas_id = ? WHERE id = ?", canvasID, project).Error)
	objects := &sourceObjects{data: make(map[string][]byte)}
	store := scriptStore(db)
	_, command := sourceCommand()
	command.ProjectID = project
	command.Sources[0].Document.Content[0].Content[0].Text = "雨夜。车站。"
	source, err := script.NewSourceService(store, objects, time.Now).Write(ctx, scriptActor(actor), command)
	require.NoError(t, err)
	view, err := store.Episodes(ctx, scriptActor(actor), project, source.VersionID)
	require.NoError(t, err)
	formal, err := store.ConfirmSplit(ctx, scriptActor(actor), script.SplitCommand{
		ProjectID: project, VersionID: source.VersionID, ExpectedRevision: source.ScriptRevision, Key: uuid.New(),
		RequestID: uuid.New(), CandidateSetID: source.SplitSetID, Boundaries: view.Candidate.Boundaries,
	}, time.Now().UTC())
	require.NoError(t, err)
	require.Len(t, formal.Episodes, 1)
	episode := formal.Episodes[0].ID

	require.NoError(t, db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		binding := workspacepg.MainCanvasProjection(tx, actor.OrgID, project, true)
		document := canvaspg.LiveMainCanvasProjection(tx, binding, true)
		head, err := scriptpg.ReadEpisodeProductionHead(ctx, tx, document, project, actor.OrgID, episode, true)
		require.NoError(t, err)
		require.Equal(t, source.VersionID, head.VersionID)
		require.Equal(t, canvasID, head.CanvasID)
		for _, row := range []struct {
			query string
			id    uuid.UUID
		}{
			{"SELECT id FROM workspace.project WHERE id=? FOR UPDATE NOWAIT", project},
			{"SELECT id FROM canvas.document WHERE id=? FOR UPDATE NOWAIT", canvasID},
			{"SELECT id FROM script.episode WHERE id=? FOR UPDATE NOWAIT", episode},
		} {
			err := owner.WithContext(ctx).Transaction(func(other *gorm.DB) error {
				var id uuid.UUID
				return other.Raw(row.query, row.id).Row().Scan(&id)
			})
			var dbErr *pgconn.PgError
			require.ErrorAs(t, err, &dbErr)
			require.Equal(t, "55P03", dbErr.Code)
		}
		return nil
	}))

	character, version := uuid.New(), uuid.New()
	require.NoError(t, owner.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(`INSERT INTO bible."character"(id,org_id,project_id,revision,current_version_id,confirmed_version_id,created_at,updated_at)
 VALUES(?,?,?,1,?,?,now(),now())`, character, actor.OrgID, project, version, version).Error; err != nil {
			return err
		}
		return tx.Exec(`INSERT INTO bible.character_version(id,org_id,project_id,entry_id,version_no,actor_id,created_at,origin,content,content_sha256)
 VALUES(?,?,?,?,1,?,now(),'manual','{"name":"小雨","description":"深色外套"}',repeat('a',64))`, version, actor.OrgID, project, character, actor.ID).Error
	}))
	scope := agentdomain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project, CanvasID: &canvasID}
	boundary := agentwire.NewBoundary(db, nil).WithSourceObjects(objects)
	wrong := &agent.EpisodeSettings{References: []agent.EpisodeReference{{Kind: "character", EntryID: character, VersionID: uuid.New()}}}
	_, err = boundary.EpisodeProduction(ctx, scope, episode, wrong)
	require.ErrorIs(t, err, agentdomain.ErrConflict)
	settings := &agent.EpisodeSettings{References: []agent.EpisodeReference{{Kind: "character", EntryID: character, VersionID: version}}}
	plan, err := boundary.EpisodeProduction(ctx, scope, episode, settings)
	require.NoError(t, err)
	require.EqualValues(t, 1, plan.Revision)
	require.NotEmpty(t, plan.Continuity)
	require.Len(t, plan.Scenes, 1)
	require.Len(t, plan.Definitions, 1)
	require.Equal(t, "小雨", plan.Definitions[0].Name)
	replayed, err := boundary.EpisodeProduction(ctx, scope, episode, settings)
	require.NoError(t, err)
	require.Equal(t, plan, replayed)

	require.NoError(t, owner.Exec(`UPDATE bible."character" SET is_delete = true WHERE id = ?`, character).Error)
	withdrawn, err := boundary.EpisodeProduction(ctx, scope, episode, nil)
	require.NoError(t, err)
	require.True(t, withdrawn.NeedsReview)
	require.Empty(t, withdrawn.Continuity)
	require.NoError(t, owner.Exec("UPDATE canvas.document SET is_delete = true WHERE id = ?", canvasID).Error)
	_, err = boundary.EpisodeProduction(ctx, scope, episode, nil)
	require.ErrorIs(t, err, agentdomain.ErrNotFound)
}
