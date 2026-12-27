package agentboundary_test

import (
	"encoding/json"
	"fmt"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

func episodeEditors(t *testing.T, db *gorm.DB, project uuid.UUID, author identity.Principal) (identity.Principal, identity.Principal) {
	t.Helper()
	id, team, scope := uuid.New(), uuid.New(), uuid.New()
	require.NoError(t, db.Exec(`INSERT INTO identity."user"(id,org_id,login_name,display_name,role,password_hash,must_change_password) VALUES(?,?,?,'Second editor','producer','fixture',false)`, id, author.OrgID, "episode-editor-"+id.String()).Error)
	other := identityfixture.Session(t, db, identity.Principal{ID: id, OrgID: author.OrgID, Role: author.Role})
	require.NoError(t, db.Exec(`INSERT INTO workspace.team(id,name,created_by) VALUES(?,'Studio fixture',?)`, team, author.ID).Error)
	require.NoError(t, db.Exec(`INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,'team_admin','active',now(),'created'),(?,?,'team_admin','active',now(),'invited')`, team, author.ID, team, id).Error)
	require.NoError(t, db.Exec(`INSERT INTO workspace.creation_scope(id,kind,team_id,physical_scope_id) VALUES(?,'team',?,?)`, scope, team, author.OrgID).Error)
	require.NoError(t, db.Exec(`UPDATE workspace.project SET owner_scope_id=? WHERE id=?`, scope, project).Error)
	author.ScopeID, other.ScopeID = scope, scope
	return author, other
}

func (s episodeStudio) cutStore() *pgcanvas.Store {
	return pgcanvas.NewScopedStore(s.business, func(tx *gorm.DB) canvas.MediaReader {
		return mediawire.LegacyAssetReader(media.NewAssetQuery(pgmedia.NewScopedStore(tx, mediawire.NewMediaWorkerScopeAccess)))
	}, mediawire.NewWorkerCanvasProjectAccess).WithDraftSources(promptwire.DraftSources(nil))
}

func (s episodeStudio) shotEditProposal(t *testing.T, state canvas.YjsState, id uuid.UUID) string {
	t.Helper()
	client := s.public.Client()
	base := s.public.URL + "/api/projects/" + s.project.String() + "/agent"
	var skills []domain.SkillVersion
	decode(t, requestJSON(t, client, "GET", base+"/skills", nil, nil, 200), &skills)
	var digest string
	for _, skill := range skills {
		if skill.BuiltinName == "canvas-shot-field" {
			digest = skill.ResourceHash
		}
	}
	require.NotEmpty(t, digest)
	var session runtimeclient.SessionView
	decode(t, requestJSON(t, client, "POST", base+"/sessions", map[string]any{"request_id": uuid.NewString(), "title": "局部修订", "canvas_id": s.canvas}, nil, 201), &session)
	runs := base + "/sessions/" + session.Id + "/runs"
	selection := map[string]any{"canvas_id": s.canvas, "revision": fmt.Sprint(state.CommandDocument.Revision), "commit_seq": fmt.Sprint(state.CommitSeq), "node_ids": []uuid.UUID{id}}
	manifest := map[string]any{"model_key": "boundary-fixture", "builtin_skills": []map[string]string{{"name": "canvas-shot-field", "digest": digest}}, "shot_field": "framing", "canvas_selection": selection}
	var run runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, "POST", runs, map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "canvas_id": s.canvas, "input": boundaryDraft("只改选中镜头的景别为近景，保留其余内容"), "budget_micros": 1000000, "manifest": manifest}, nil, 202), &run)
	endpoint := runs + "/" + run.RootRunId
	result := waitState(t, client, endpoint, "completed")
	for _, event := range result.Events {
		if proposal, ok := event.Payload["shot_field_proposal"].(map[string]any); ok {
			return endpoint + "/shot-fields/" + proposal["id"].(string)
		}
	}
	t.Fatal("missing field proposal")
	return ""
}

func episodeNode(t *testing.T, state canvas.YjsState, id uuid.UUID) graph.Node {
	t.Helper()
	for _, n := range state.CommandDocument.Nodes {
		if n.ID == id {
			return n
		}
	}
	t.Fatalf("missing node %s", id)
	return graph.Node{}
}

func (s episodeStudio) state(t *testing.T) canvas.YjsState {
	t.Helper()
	state, err := s.cutStore().LoadYjs(t.Context(), s.actor, s.canvas)
	require.NoError(t, err)
	return state
}

func editorField(t *testing.T, node graph.Node, name string, value any) graph.Operation {
	t.Helper()
	op := canvasfixture.Field(node.ID, []string{"config", name}, value)
	present := true
	observed := node.Config
	if name == "text_content" {
		// The editor compares the full text group. Presentation parameters
		// belong to config.editor and must survive a concurrent text edit.
		observed = graph.NodeConfig{
			Text: observed.Text, Format: observed.Format, FormatVersion: observed.FormatVersion,
			Composer: observed.Composer, RichText: observed.RichText,
		}
		if observed.Text != nil && observed.Format == "" {
			observed.Format, observed.FormatVersion = "plain", 1
		}
	}
	raw, err := json.Marshal(observed)
	require.NoError(t, err)
	op.ExpectedExists, op.Expected = &present, raw
	return op
}

func checkEpisodeShotEdit(t *testing.T, s episodeStudio, ep string, choice app.EpisodeAssembly, preview app.SceneTimeline) app.SceneTimeline {
	t.Helper()
	state := s.state(t)
	target := preview.Shots[2]
	node := episodeNode(t, state, target.NodeID)
	other := episodeNode(t, state, preview.Shots[0].NodeID)
	proposal := s.shotEditProposal(t, state, target.NodeID)
	timeline := episodeNode(t, state, *preview.TimelineNodeID)
	manual := *timeline.Config.Timeline
	manual.Tracks = append(slices.Clone(manual.Tracks), graph.TimelineTrack{ID: uuid.New(), Kind: "audio", Label: "保留手工环境声轨", Locked: true, Visible: true})
	// A second editor reorders cards spatially, adjusts shot 3 dialogue and trims the cut.
	manual.Clips = slices.Clone(manual.Clips)
	manual.Clips[0].DurationMS -= 100
	manual.Clips[0].SourceStartMS = 100
	ops := canvasfixture.Positions([]graph.Move{{ID: node.ID, X: other.X, Y: other.Y}, {ID: other.ID, X: node.X, Y: node.Y}})
	ops = append(ops, editorField(t, node, "text_content", map[string]string{"text": "阿禾带着行李箱。\n景别：特写\n对白：记得带票。"}), editorField(t, timeline, "timeline", map[string]any{"timeline": manual}))
	_, err := canvasfixture.NewEditService(s.cutStore()).Edit(t.Context(), s.collaborator, s.canvas, uuid.NewString(), canvasfixture.EditInput{Operations: ops})
	require.NoError(t, err)
	before := s.state(t)
	require.Equal(t, other.X, episodeNode(t, before, node.ID).X)
	client := s.public.Client()
	project := s.public.URL + "/api/projects/" + s.project.String() + ep
	for range 2 {
		requestJSON(t, client, "POST", proposal, map[string]any{"decision": "adopted"}, nil, 200)
	}
	after := s.state(t)
	require.Equal(t, before.CommandDocument.Revision+1, after.CommandDocument.Revision)
	require.Equal(t, before.CommandDocument.Edges, after.CommandDocument.Edges)
	require.Len(t, after.CommandDocument.Nodes, len(before.CommandDocument.Nodes))
	for _, n := range before.CommandDocument.Nodes {
		current := episodeNode(t, after, n.ID)
		if n.ID != node.ID {
			require.Equal(t, n, current)
			continue
		}
		require.Equal(t, n.X, current.X)
		require.Equal(t, n.Y, current.Y)
		content, e := current.TextInput()
		require.NoError(t, e)
		require.Equal(t, "阿禾带着行李箱。\n景别：近景\n对白：记得带票。", content.PlainText)
	}
	read := func() app.SceneTimeline {
		var result app.SceneTimeline
		choice.Digest = ""
		decode(t, requestJSON(t, client, "POST", project+"/timeline", choice, nil, 200), &result)
		return result
	}
	requestJSON(t, client, "POST", project+"/timeline", choice, nil, 409)
	updated := read()
	require.Empty(t, updated.Digest)
	require.Zero(t, updated.ExportRevision)
	for i, shot := range updated.Shots {
		if i == 2 {
			require.Equal(t, "needs_review", shot.Status)
			continue
		}
		require.Equal(t, preview.Shots[i], shot)
	}
	confirm := app.EpisodeTakeChoice{NodeID: node.ID, CommandID: choice.Commands[0], Continuity: choice.Continuity, ShotDigest: target.ShotDigest,
		AssetID: *target.AssetID, Revision: target.Revision, PreviousAssetID: target.AssetID, PreviousRevision: target.Revision}
	requestJSON(t, client, "POST", project+"/takes", confirm, nil, 409)
	confirm.ShotDigest = updated.Shots[2].ShotDigest
	for range 2 {
		requestJSON(t, client, "POST", project+"/takes", confirm, nil, 200)
	}
	final := read()
	require.NotEmpty(t, final.Digest)
	require.NotEqual(t, preview.Digest, final.Digest)
	require.Equal(t, preview.TimelineNodeID, final.TimelineNodeID)
	require.Positive(t, final.ExportRevision)
	require.Equal(t, episodeNode(t, before, timeline.ID), episodeNode(t, s.state(t), timeline.ID))
	return final
}
