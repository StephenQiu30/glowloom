package analytics_test

import (
	"bytes"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"

	centerpg "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

func TestLogCenterScopedSourcesAndAuditBoundary(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Now().UTC()
	admin := seedActor(t, tx, now, uuid.New())
	admin.PlatformRole = "platform_admin"
	admin.PlatformEpoch = 2
	run(t, tx, `UPDATE identity."user" SET platform_role='platform_admin',platform_epoch=2 WHERE id=?`, admin.ID)
	audit := seedActor(t, tx, now, uuid.New())
	proj := seedProject(t, tx, audit, audit.ScopeID)
	run(t, tx, "INSERT INTO log_center.access_grant VALUES(?,'coverage','auditor',?)", audit.ID, audit.ScopeID)
	doc, session := uuid.New(), uuid.New()
	run(t, tx, `INSERT INTO canvas.document(id,project_id,name) VALUES(?,?,'PRIVATE_BODY')`, doc, proj)
	run(t, tx, `INSERT INTO canvas.collab_receipt(document_id,epoch,actor_id,session_id,update_id,request_hash,response_body) VALUES(?,?,?,?,?,repeat('a',64),'{"secret":"PRIVATE_BODY"}')`, doc, uuid.New(), audit.ID, uuid.New(), uuid.New())
	run(t, tx, `INSERT INTO agent.service_sessions(id,actor_id,org_id,scope_id,project_id,title,request_id,content_hash)VALUES(?,?,?,?,?,'PRIVATE_BODY',?,'fixture')`, session, audit.ID, audit.OrgID, audit.ScopeID, proj, uuid.New())
	run(t, tx, `INSERT INTO agent.service_runs(id,session_id,request_id,content_hash,goal,manifest,prompt_revisions,submission_id,accepted_revision,status,completed_at) VALUES(?,?,?,'fixture','PRIVATE_BODY','{}','{}',?,1,'failed',clock_timestamp())`, uuid.New(), session, uuid.New(), uuid.New())
	run(t, tx, `INSERT INTO infra.outbox_dead_letter(event_id,event_create_time,topic,partition_key,payload,headers,attempt_count,error_class,failed_at) VALUES(?,now(),'PRIVATE_BODY','PRIVATE_BODY','{}','{}',1,'PRIVATE_BODY',now())`, uuid.New())
	run(t, tx, `INSERT INTO audit.audit_log(id,org_id,project_id,actor_kind,action,object_type,object_id,after)VALUES(?,?,?,'user','PRIVATE_BODY','PRIVATE_BODY','PRIVATE_BODY','{"secret":"PRIVATE_BODY"}')`, uuid.New(), audit.OrgID, proj)
	model, job := uuid.New(), uuid.New()
	run(t, tx, "INSERT INTO ai.model(id,name,document) VALUES(?,'fixture','{}')", model)
	run(t, tx, "INSERT INTO ai.account(scope_id)VALUES(?)", audit.ScopeID)
	run(t, tx, `INSERT INTO ai.request(id,scope_id,actor_id,origin,idempotency_key,input_hash,model_id,contract,stream,deadline,state)VALUES(?,?,?,'fixture',?,repeat('0',64),?,'{}',false,now(),'settled')`, job, audit.ScopeID, audit.ID, job.String(), model)
	run(t, tx, `INSERT INTO ai.output(request_id,asset_id,receipt_sha256,sha256,manifest_sha256,manifest,kind,state,summary) VALUES(?,?,repeat('a',64),repeat('b',64),repeat('c',64),'{"url":"PRIVATE_BODY"}','video','ready','{}')`, job, uuid.New())
	run(t, tx, "SET LOCAL ROLE glowloom_app")
	collector := centerpg.NewCollector(tx, "coverage")
	ctx := t.Context()
	for _, source := range []string{"audit", "infra", "canvas", "agent", "media"} {
		if e := collector.Import(ctx, source, now.Add(-time.Hour)); e != nil {
			t.Fatal(source, e)
		}
	}
	svc := centerpg.NewCenter(tx, "coverage", time.Now)
	f := domain.CenterFilter{From: now.Add(-time.Hour), To: time.Now().UTC()}
	page, e := svc.Read(ctx, admin, f, false)
	if e != nil {
		t.Fatal(e)
	}
	counts := map[string]int{}
	for _, ev := range page.Events {
		counts[ev.Service]++
	}
	if counts["agent"] != 2 || counts["media"] != 1 || counts["canvas"] != 1 || counts["infra"] != 1 || counts["audit"] != 0 {
		t.Fatal(counts)
	}
	page2, e := svc.Read(ctx, audit, f, false)
	if e != nil || len(page2.Events) != 1 || page2.Events[0].Operation != "audit.recorded" || len(page2.Sources) != 1 || page2.Sources[0].Service != "audit" {
		t.Fatalf("audit scope: %v %+v", e, page2)
	}
	b, _ := json.Marshal([]domain.CenterPage{page, page2})
	if bytes.Contains(b, []byte("PRIVATE_BODY")) {
		t.Fatal("private source leaked")
	}
}
