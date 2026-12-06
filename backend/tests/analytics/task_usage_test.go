package analytics_test

import (
	"errors"
	"net/url"
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"

	dc "github.com/StephenQiu30/glowloom-server/backend/internal/datacenter"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestTaskUsageScopingAndPublishedDimensions(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Now().UTC()
	start := now.Truncate(24*time.Hour).AddDate(0, 0, -1)
	at := start.Add(5 * time.Hour)
	admin := seedActor(t, tx, now, uuid.New())
	member := seedActor(t, tx, now, admin.OrgID)
	team, scope := uuid.New(), uuid.New()
	run(t, tx, `INSERT INTO workspace.team(id,name,created_by) VALUES(?,'Team usage fixture',?)`, team, admin.ID)
	run(t, tx, `INSERT INTO workspace.team_member(team_id,user_id,role,status,source,joined_at)
 VALUES(?,?,'team_admin','active','created',?),(?,?,'member','active','invited',?)`,
		team, admin.ID, at, team, member.ID, at)
	run(t, tx, `INSERT INTO workspace.creation_scope(id,kind,team_id,physical_scope_id) VALUES(?,'team',?,?)`, scope, team, admin.OrgID)
	project, canvas := seedProject(t, tx, admin, scope), uuid.New()
	run(t, tx, `UPDATE workspace.project SET name='Fixture Studio' WHERE id=?`, project)
	run(t, tx, `INSERT INTO canvas.document(id,project_id,name) VALUES(?,?,'Fixture Storyboard')`, canvas, project)
	run(t, tx, `UPDATE identity."user" SET display_name='Fixture Artist' WHERE id=?`, member.ID)

	image := seedOperation(t, tx, at, member, project, "completed")
	video := seedOperation(t, tx, at, admin, project, "failed")
	run(t, tx, `UPDATE operation.operation SET capability='video.generate' WHERE id=?`, video)
	run(t, tx, `UPDATE operation.operation SET source_context=jsonb_build_object('canvas_id',?::text,'node_id',?::text,'revision',1) WHERE id=?`,
		canvas.String(), uuid.NewString(), image)
	seedOperation(t, tx, at, admin, seedProject(t, tx, admin, admin.ScopeID), "completed")
	session, chat := uuid.New(), uuid.New()
	run(t, tx, `INSERT INTO agent.service_sessions(id,actor_id,org_id,scope_id,project_id,canvas_id,title,request_id,content_hash)
 VALUES(?,?,?,?,?,?,'Fixture conversation',?,'fixture')`,
		session, member.ID, admin.OrgID, scope, project, canvas, uuid.New())
	run(t, tx, `INSERT INTO agent.service_runs(id,session_id,request_id,content_hash,goal,manifest,prompt_revisions,submission_id,accepted_revision,status,created_at)
 VALUES(?,?,?,'fixture','Fixture chat','{}','{}',?,1,'completed',?)`, chat, session, uuid.New(), uuid.New(), at)
	run(t, tx, `INSERT INTO agent_business.run_authorization(root_run_id,session_id,submission_id,request_id,content_hash,scope,budget_micros)
 VALUES(?,?,?,?,'fixture','{}',0)`, chat, session, uuid.New(), uuid.New())
	if err := dc.Publish(t.Context(), tx); err != nil {
		t.Fatal(err)
	}

	store := dc.Store{DB: tx, Clock: func() time.Time { return now }}
	day := start.Format(time.DateOnly)
	q := url.Values{"from": {day}, "to": {day}, "zone": {"UTC"}}
	report, err := store.TaskUsage(t.Context(), admin, &team, q)
	if err != nil || report.Total != 3 || len(report.Rows) != 3 || len(report.Buckets) != 3 {
		t.Fatalf("team usage = %+v, %v", report, err)
	}
	for _, row := range report.Rows {
		if row.Kind == "video" {
			if row.CanvasID != "" || row.Status != "failed" {
				t.Fatalf("video context = %+v", row)
			}
			continue
		}
		if row.ActorName != "Fixture Artist" || row.ProjectName != "Fixture Studio" ||
			row.CanvasID != canvas.String() || row.CanvasName != "Fixture Storyboard" {
			t.Fatalf("task context = %+v", row)
		}
	}

	q.Set("kind", "text")
	q.Set("search", "storyboard")
	q.Set("generation", strconv.FormatInt(report.Generation, 10))
	filtered, err := store.TaskUsage(t.Context(), admin, &team, q)
	if err != nil || filtered.Total != 1 || len(filtered.Rows) != 1 || filtered.Rows[0].Kind != "text" {
		t.Fatalf("filtered usage = %+v, %v", filtered, err)
	}
	run(t, tx, `INSERT INTO data_center.grant_scope(actor_id,scope_id,details) VALUES(?,?,true)`, member.ID, scope)
	platform, err := store.TaskUsage(t.Context(), member, nil, q)
	if err != nil || platform.Total != 1 {
		t.Fatalf("platform usage under detail grant = %+v, %v", platform, err)
	}
	for _, tc := range []struct {
		user identity.Principal
		team uuid.UUID
	}{{member, team}, {admin, uuid.New()}} {
		if _, err := store.TaskUsage(t.Context(), tc.user, &tc.team, q); !errors.Is(err, identity.ErrForbidden) {
			t.Fatalf("unauthorized team usage = %v", err)
		}
	}
	run(t, tx, `UPDATE workspace.team_member SET role='member' WHERE user_id=? AND team_id=?`, admin.ID, team)
	if _, err := store.TaskUsage(t.Context(), admin, &team, q); !errors.Is(err, identity.ErrForbidden) {
		t.Fatalf("revoked team usage = %v", err)
	}
}
