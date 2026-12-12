package analytics_test

import (
	"encoding/json"
	"errors"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	dc "github.com/StephenQiu30/glowloom-server/backend/internal/datacenter"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestDataCenterCountsDeliveredOutputsAndActualSkillReceipts(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Now().UTC()
	day := now.Truncate(24*time.Hour).AddDate(0, 0, -1)
	at := day.Add(3 * time.Hour)
	a := seedActor(t, tx, now, uuid.New())
	p := seedProject(t, tx, a, a.ScopeID)
	peer := seedActor(t, tx, now, uuid.New())
	peerProject := seedProject(t, tx, peer, peer.ScopeID)
	run(t, tx, `INSERT INTO media.storage_profile(id,provider,endpoint,signing_endpoint,region,bucket,addressing_style,resource_identity)
	 VALUES('analytics','cos','http://127.0.0.1:19000','http://127.0.0.1:19000','test','fixture','path',repeat('f',64))`)
	for _, fixture := range []struct {
		actor   identity.Principal
		project uuid.UUID
	}{{a, p}, {peer, peerProject}} {
		for _, kind := range []string{"image", "video", "audio"} {
			op := seedOperation(t, tx, at, fixture.actor, fixture.project, "completed")
			run(t, tx, `UPDATE operation.operation SET capability=? WHERE id=?`, kind+".generate", op)
			loc, asset := uuid.New(), uuid.New()
			key := "analytics/" + asset.String()
			run(t, tx, `INSERT INTO media.object_location(id,profile_id,bucket,object_key,state) VALUES(?,'analytics','fixture',?,'accepted')`, loc, key)
			run(t, tx, `INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,object_location_id,mime_type,byte_size,moderation_status,source_operation_id,provider_key,model_key,region,create_time)
			 VALUES(?,?,?,'generated','ready',?,?,'application/octet-stream',16,'passed',?,'fixture','fixture','domestic',?)`, asset, fixture.project, kind, key, loc, op, at)
			run(t, tx, `INSERT INTO operation.operation_output(id,project_id,operation_id,seq_no,kind,media_asset_id,moderation_status,create_time)
			 SELECT gen_random_uuid(),?,?,seq,'media',?,'passed',? FROM generate_series(1,2) seq`, fixture.project, op, asset, at)
		}
	}
	model, request, location, asset := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	key := "analytics/" + asset.String()
	run(t, tx, `INSERT INTO ai.model(id,name,document) VALUES(?,'fixture video','{"capability":"video.generate"}')`, model)
	run(t, tx, `INSERT INTO ai.request(id,scope_id,project_id,actor_id,origin,idempotency_key,input_hash,model_id,contract,stream,deadline,state,created_at)
	 VALUES(?,?,?,?,'canvas',?,repeat('0',64),?,'{}',false,?,'settled',?)`, request, a.ScopeID, p, a.ID, request.String(), model, now, at)
	run(t, tx, `INSERT INTO media.object_location(id,profile_id,bucket,object_key,state) VALUES(?,'analytics','fixture',?,'accepted')`, location, key)
	run(t, tx, `INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,object_location_id,mime_type,byte_size,moderation_status,source_ai_request_id,provider_key,model_key,region,create_time)
	 VALUES(?,?,'video','generated','ready',?,?,'video/mp4',16,'skipped',?,'fixture','fixture','domestic',?)`, asset, p, key, location, request, at)
	run(t, tx, `INSERT INTO ai.output(request_id,asset_id,receipt_sha256,sha256,manifest_sha256,manifest,kind,state,summary,updated_at)
	 VALUES(?,?,repeat('1',64),repeat('2',64),repeat('3',64),'{}','video','ready','{}',?)`, request, asset, at)
	invalid := uuid.New()
	run(t, tx, `INSERT INTO ai.request(id,scope_id,project_id,actor_id,origin,idempotency_key,input_hash,model_id,contract,stream,deadline,state,created_at)
	 VALUES(?,?,?,?,'canvas',?,repeat('0',64),?,'{}',false,?,'settled',?)`, invalid, a.ScopeID, p, a.ID, invalid.String(), model, now, at)
	run(t, tx, `INSERT INTO ai.output(request_id,asset_id,receipt_sha256,sha256,manifest_sha256,manifest,kind,state,summary,updated_at)
	 VALUES(?,?,repeat('4',64),repeat('5',64),repeat('6',64),'{}','video','ready','{}',?)`, invalid, uuid.New(), at)
	textOp := seedOperation(t, tx, at, a, p, "completed")
	run(t, tx, `UPDATE operation.operation SET capability='text.generate' WHERE id=?`, textOp)
	run(t, tx, `INSERT INTO operation.operation_output(id,project_id,operation_id,seq_no,kind,json_payload,moderation_status,create_time) VALUES
	 (gen_random_uuid(),?,?,1,'json','{"text":"创作正文"}','passed',?), (gen_random_uuid(),?,?,2,'json','{"text":" "}','passed',?),
	 (gen_random_uuid(),?,?,3,'json','{"text":"未通过审核"}','rejected',?)`, p, textOp, at, p, textOp, at, p, textOp, at)

	session, observed, pinnedOnly := uuid.New(), uuid.New(), uuid.New()
	digest := strings.Repeat("a", 64)
	run(t, tx, `INSERT INTO agent.skill_revisions(digest,bundle) VALUES(?,'{"name":"storyboard"}')`, digest)
	run(t, tx, `INSERT INTO agent.service_sessions(id,actor_id,org_id,scope_id,project_id,title,request_id,content_hash) VALUES(?,?,?,?,?,'fixture',?,'fixture')`, session, a.ID, a.OrgID, a.ScopeID, p, uuid.New())
	for i, id := range []uuid.UUID{observed, pinnedOnly} {
		run(t, tx, `INSERT INTO agent.service_runs(id,session_id,request_id,content_hash,goal,manifest,skill_revisions,prompt_revisions,submission_id,accepted_revision,status,created_at,completed_at)
		 VALUES(?,?,?,'fixture','fixture','{}',jsonb_build_array(?::text),'{}',?,?,'completed',?,?)`, id, session, uuid.New(), digest, uuid.New(), i+1, at, at)
	}
	for i, event := range []string{"skill.activated", "skill.applied", "skill.applied", "workflow.node.completed", "workflow.node.completed"} {
		run(t, tx, `INSERT INTO agent.service_run_events(run_id,seq,event_type,payload,created_at)
		 VALUES(?,?,?,jsonb_build_object('skill_digest',?::text,'node_id','shot-1'),?)`, observed, i+1, event, digest, at)
	}
	run(t, tx, `INSERT INTO agent.service_public_messages(run_id,seq,message_id,kind,content,created_at) VALUES
	 (?,1,gen_random_uuid(),'assistant','已交付正文',?), (?,1,gen_random_uuid(),'assistant','状态通知',?)`, observed, at, pinnedOnly, at)
	run(t, tx, `INSERT INTO agent.service_run_events(run_id,seq,event_type,payload,created_at) VALUES
	 (?,6,'run.completed','{}',?), (?,1,'run.completed','{"canvas_draft":{}}',?)`, observed, at, pinnedOnly, at)
	run(t, tx, `INSERT INTO data_center.grant_scope(actor_id,scope_id,details) VALUES(?,?,true)`, a.ID, a.ScopeID)
	var previousGeneration int64
	if err := tx.Raw(`INSERT INTO data_center.publication(as_of,metric_version)
	 VALUES(?,?) RETURNING id`, now.Add(-2*time.Minute), dc.Version).Scan(&previousGeneration).Error; err != nil {
		t.Fatal(err)
	}
	if err := dc.Publish(t.Context(), tx); err != nil {
		t.Fatal(err)
	}
	store := dc.Store{DB: tx, Environment: "local", Clock: time.Now}
	q := url.Values{"zone": {"UTC"}, "from": {day.Format("2006-01-02")}, "to": {day.Format("2006-01-02")}}
	report, err := store.Report(t.Context(), a, q)
	if err != nil || report.Execution == nil {
		t.Fatalf("scoped execution report: %v %+v", err, report.Execution)
	}
	s := report.Execution
	if len(s.OutputTrend) != 1 || s.OutputTrend[0] != (dc.OutputDay{Day: day.Format("2006-01-02"), Image: 1, Video: 2, Audio: 1, Text: 2}) {
		t.Fatalf("verified creations: %+v", s.OutputTrend)
	}
	if s.SkillTotal.Current != 3 || len(s.SkillCalls) != 1 || s.SkillCalls[0].Key != "storyboard" || s.SkillTrend[0].Current != 3 {
		t.Fatalf("observed Skill calls: %+v", s)
	}
	q.Set("generation", strconv.FormatInt(previousGeneration, 10))
	previous, err := store.Report(t.Context(), a, q)
	if err != nil || previous.Execution != nil {
		t.Fatalf("uncovered snapshot reported zeroes as data: %v %+v", err, previous.Execution)
	}
	run(t, tx, `UPDATE data_center.grant_scope SET details=false WHERE actor_id=?`, a.ID)
	restricted, err := store.Report(t.Context(), a, nil)
	if err != nil || !restricted.Suppressed || restricted.Execution != nil {
		t.Fatalf("restricted report leaked execution details: %v %+v", err, restricted.Execution)
	}
}

func TestDataCenterPublicationDrillExportAndRevocation(t *testing.T) {
	tx := analyticsTransaction(t)
	ctx := t.Context()
	now := time.Now().UTC()
	actor := seedActor(t, tx, now, uuid.New())
	peer := seedActor(t, tx, now, uuid.New())
	own := seedProject(t, tx, actor, actor.ScopeID)
	other := seedProject(t, tx, peer, peer.ScopeID)
	modelA, modelB := uuid.New(), uuid.New()
	today := now.Truncate(24 * time.Hour)
	start := today.AddDate(0, 0, -1)
	for i, base := range []time.Time{start.AddDate(0, 0, -1), start} {
		nA, nB := 10, 10
		if i == 1 {
			nA, nB = 55, 25
		}
		run(t, tx, `INSERT INTO operation.operation(id,project_id,target_type,capability,mode,input_hash,origin,status,model_profile_version_id,region,confirmed_by,confirmed_at,quote_micros,quote_expires_at,create_time)
   SELECT gen_random_uuid(),?,'free','image.generate','standard','synthetic','canvas',CASE WHEN i<=? OR (i>500 AND i<=500+?) THEN 'failed' ELSE 'completed' END,
   CASE WHEN i<=500 THEN ?::uuid ELSE ?::uuid END,'domestic',?,?,100,?,? FROM generate_series(1,1000) i`, own, nA, nB, modelA, modelB, actor.ID, base.Add(time.Hour), base.Add(2*time.Hour), base)
	}
	_ = seedOperation(t, tx, start.Add(3*time.Hour), peer, other, "failed")
	run(t, tx, "INSERT INTO data_center.grant_scope(actor_id,scope_id,details,exportable) VALUES(?,?,true,true),(?,?,true,true)", actor.ID, actor.ScopeID, peer.ID, peer.ScopeID)
	if e := dc.Publish(ctx, tx); e != nil {
		t.Fatal("publish", e)
	}
	store := dc.Store{DB: tx, Environment: "local", Clock: time.Now}
	q := url.Values{"zone": {"UTC"}, "from": {start.Format("2006-01-02")}, "to": {start.Format("2006-01-02")}, "scope": {actor.ScopeID.String()}}
	report, e := store.Report(ctx, actor, q)
	if e != nil {
		t.Fatal(e)
	}
	x := report.Metrics["failure"]
	if x.Current != 80 || x.Previous != 20 || x.CurrentBase != 1000 || x.PreviousBase != 1000 {
		t.Fatal(x)
	}
	if len(report.Groups) != 2 || report.Groups[0].Key != modelA.String() || report.Groups[0].Contribution == nil || *report.Groups[0].Contribution != 75 {
		t.Fatal(report.Groups)
	}
	q.Set("group", modelA.String())
	g, e := store.Report(ctx, actor, q)
	if e != nil || g.Total != 55 || len(g.Rows) != 50 {
		t.Fatal("first page", g.Total, e)
	}
	q.Set("page", "1")
	next, e := store.Report(ctx, actor, q)
	if e != nil || len(next.Rows) != 5 || next.Rows[0].Key == g.Rows[0].Key {
		t.Fatal("second page", e)
	}
	ref, e := store.Save(ctx, actor, dc.ReferenceRequest{Purpose: "fixed", Criteria: g.Criteria, Generation: g.Generation})
	if e != nil {
		t.Fatal("save", e)
	}
	again, duplicateErr := store.Save(ctx, actor, dc.ReferenceRequest{Purpose: "fixed", Criteria: g.Criteria, Generation: g.Generation})
	if duplicateErr != nil || again.ID != ref.ID {
		t.Fatal("idempotent view", duplicateErr)
	}
	exp, e := store.Save(ctx, actor, dc.ReferenceRequest{Purpose: "export", Criteria: g.Criteria, Generation: g.Generation})
	if e != nil {
		t.Fatal("export", e)
	}
	_, file, e := store.Resolve(ctx, actor, uuid.MustParse(exp.ID), true)
	if e != nil || file.Count != 55 {
		t.Fatal("download", file.Count, e)
	}
	if _, _, err := store.Resolve(ctx, peer, uuid.MustParse(ref.ID), false); !errors.Is(err, identity.ErrForbidden) {
		t.Fatal("cross scope", err)
	}
	run(t, tx, "UPDATE data_center.reference SET expires_at=now()-interval '1 second' WHERE id=?", ref.ID)
	replacement, err := store.Save(ctx, actor, dc.ReferenceRequest{Purpose: "fixed", Criteria: g.Criteria, Generation: g.Generation})
	if err != nil || replacement.ID == ref.ID {
		t.Fatalf("expired view must be replaced: %+v, %v", replacement, err)
	}
	if _, _, err := store.Resolve(ctx, actor, uuid.MustParse(ref.ID), false); err == nil {
		t.Fatal("replaced reference still resolves")
	}
	ref = replacement
	run(t, tx, "UPDATE data_center.grant_scope SET exportable=false WHERE actor_id=?", actor.ID)
	if _, _, err := store.Resolve(ctx, actor, uuid.MustParse(exp.ID), true); !errors.Is(err, identity.ErrForbidden) {
		t.Fatal("revoked download", err)
	}
	var rejected int
	if err := tx.Raw("SELECT count(*) FROM data_center.audit WHERE reference_id=? AND action='download_denied'", exp.ID).Scan(&rejected).Error; err != nil || rejected != 1 {
		t.Fatal("missing denied download audit", rejected, err)
	}
	run(t, tx, "UPDATE operation.operation SET status='completed' WHERE id=?", g.Rows[0].TaskID)
	run(t, tx, "UPDATE data_center.publication SET as_of=as_of-interval '2 minutes' WHERE id=?", g.Generation)
	if err := dc.Publish(ctx, tx); err != nil {
		t.Fatal(err)
	}
	q.Del("page")
	latest, e := store.Report(ctx, actor, q)
	if e != nil || latest.Total != 54 {
		t.Fatal("late correction", latest.Total, e)
	}
	q.Set("generation", strconv.FormatInt(g.Generation, 10))
	fixed, e := store.Report(ctx, actor, q)
	if e != nil || fixed.Total != 55 {
		t.Fatal("fixed generation", fixed.Total, e)
	}
	q.Set("metric", "credits")
	if _, e = store.Report(ctx, actor, q); !errors.Is(e, identity.ErrForbidden) {
		t.Fatal("finance", e)
	}
	run(t, tx, "UPDATE data_center.grant_scope SET details=false WHERE actor_id=?", actor.ID)
	restricted, e := store.Report(ctx, actor, url.Values{})
	if e != nil || !restricted.Suppressed || len(restricted.Rows)+len(restricted.Groups) != 0 {
		t.Fatal("restricted", e)
	}
	if _, _, e = store.Resolve(ctx, actor, uuid.MustParse(ref.ID), false); !errors.Is(e, identity.ErrForbidden) {
		t.Fatal("revoked details", e)
	}
}

func TestDataCenterD7CountsCreatorReturningToAnotherProject(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Now().UTC()
	actor := seedActor(t, tx, now, uuid.New())
	first := seedProject(t, tx, actor, actor.ScopeID)
	second := seedProject(t, tx, actor, actor.ScopeID)
	day := now.Truncate(24*time.Hour).AddDate(0, 0, -9)
	seedOperation(t, tx, day.Add(4*time.Hour), actor, first, "completed")
	returned := seedOperation(t, tx, day.AddDate(0, 0, 7).Add(4*time.Hour), actor, second, "completed")
	run(t, tx, "INSERT INTO data_center.grant_scope(actor_id,scope_id,details) VALUES(?,?,true)", actor.ID, actor.ScopeID)
	if err := dc.Publish(t.Context(), tx); err != nil {
		t.Fatal(err)
	}
	store := dc.Store{DB: tx, Environment: "local", Clock: time.Now}
	for _, unit := range []string{"actor", "project"} {
		q := url.Values{
			"zone": {"UTC"}, "from": {day.Format("2006-01-02")}, "to": {day.Format("2006-01-02")},
			"scope": {actor.ScopeID.String()}, "unit": {unit}, "metric": {"d7-returned"},
		}
		report, err := store.Report(t.Context(), actor, q)
		if err != nil {
			t.Fatal(err)
		}
		if len(report.Cohorts) != 1 || report.Cohorts[0].Mature != 1 || report.Cohorts[0].Returned != 1 {
			t.Fatalf("%s funnel: D7 should count one returning creator, got %+v", unit, report.Cohorts)
		}
		if len(report.Rows) != 1 || report.Rows[0].TaskID != returned.String() {
			t.Fatalf("%s funnel: D7 drill should show the return in the other project, got %+v", unit, report.Rows)
		}
	}
}

func TestDataCenterOriginalCurrencyAndClosedCohort(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Now().UTC()
	a := seedActor(t, tx, now, uuid.New())
	project := seedProject(t, tx, a, a.ScopeID)
	ctx := t.Context()
	day := now.Truncate(24*time.Hour).AddDate(0, 0, -2)
	op := seedOperation(t, tx, day.Add(4*time.Hour), a, project, "completed")
	run(t, tx, "INSERT INTO data_center.grant_scope(actor_id,organization_id,details,finance,exportable) VALUES(?,?,true,true,true)", a.ID, a.OrgID)
	attempts := []uuid.UUID{uuid.New(), uuid.New(), uuid.New()}
	for i, id := range attempts {
		run(t, tx, `INSERT INTO operation.provider_call(id,project_id,operation_id,attempt,action,provider_key,request_summary,outcome,region,create_time) VALUES(?,?,?,?,'submit','fixture','{}','ok','domestic',?)`, id, project, op, i+1, day.Add(5*time.Hour))
	}
	run(t, tx, "INSERT INTO data_center.verified_purchase VALUES('operation',?,1,'USD',2500000,repeat('a',64)),('operation',?,1,'USD',1500000,repeat('b',64)),('operation',?,1,'CNY',3000000,repeat('e',64))", attempts[0], attempts[1], attempts[2])
	run(t, tx, "INSERT INTO operation.operation_output(id,project_id,operation_id,seq_no,kind,json_payload,moderation_status,create_time) VALUES(?,?,?,1,'json','{}','passed',?)", uuid.New(), project, op, day.AddDate(0, 0, 1))
	run(t, tx, "INSERT INTO data_center.verified_cash_receipt(scope_id,project_id,provider,external_id,kind,currency,minor_amount,occurred_at,statement_sha256) VALUES(?,?,'fixture','p','payment','USD',9007199254740993,?,repeat('a',64)),(?,?,'fixture','r','refund','USD',19,?,repeat('b',64))", a.ScopeID, project, day, a.ScopeID, project, day)
	run(t, tx, "SET LOCAL ROLE glowloom_app")
	if err := dc.Publish(ctx, tx); err != nil {
		t.Fatal(err)
	}
	store := dc.Store{DB: tx, Clock: time.Now, Environment: "local"}
	q := url.Values{"from": {day.Format("2006-01-02")}, "to": {day.Format("2006-01-02")}, "zone": {"UTC"}}
	out, err := store.Report(ctx, a, q)
	if err != nil {
		t.Fatal(err)
	}
	if out.Ledger["cash/USD/payment"] != "9007199254740993" || out.Ledger["cash/USD/refund"] != "19" {
		t.Fatal(out.Ledger)
	}
	if len(out.Costs) != 2 || out.Costs[0].Currency != "CNY" || out.Costs[1].Currency != "USD" || out.Costs[1].Micros != "4000000" || out.Costs[1].Outputs != 1 || out.Costs[1].Verified != 2 || out.Costs[1].Pending != 0 {
		t.Fatal(out.Costs)
	}
	q.Set("metric", "all")
	all, e := store.Report(ctx, a, q)
	if e != nil {
		t.Fatal(e)
	}
	exp, e := store.Save(ctx, a, dc.ReferenceRequest{Purpose: "export", Criteria: all.Criteria, Generation: all.Generation})
	if e != nil {
		t.Fatal(e)
	}
	run(t, tx, "RESET ROLE")
	run(t, tx, "UPDATE data_center.grant_scope SET finance=false WHERE actor_id=?", a.ID)
	run(t, tx, "SET LOCAL ROLE glowloom_app")
	if _, _, e := store.Resolve(ctx, a, uuid.MustParse(exp.ID), true); !errors.Is(e, identity.ErrForbidden) {
		t.Fatal("mixed export after finance revocation", e)
	}
	if len(out.Models) != 1 || out.Models[0].Retried != 1 || out.Models[0].Attempts != 3 {
		t.Fatal(out.Models)
	}
}

func TestDataCenterSevenDomainsResolveTheirOwnReceipts(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Now().UTC()
	eventAt := now.Add(-2 * time.Hour)
	a := seedActor(t, tx, now, uuid.New())
	project := seedProject(t, tx, a, a.ScopeID)
	run(t, tx, "UPDATE identity.\"user\" SET platform_role='platform_admin',create_time=? WHERE id=?", eventAt, a.ID)
	a.PlatformRole = "platform_admin"
	run(t, tx, "UPDATE workspace.project SET create_time=? WHERE id=?", eventAt, project)
	run(t, tx, "INSERT INTO data_center.grant_scope(actor_id,finance) VALUES(?,true)", a.ID)
	op := seedOperation(t, tx, now, a, project, "completed")
	output, model, payment, announcement := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	run(t, tx, "INSERT INTO operation.operation_output(id,project_id,operation_id,seq_no,kind,json_payload,moderation_status,create_time) VALUES(?,?,?,1,'json','{}','passed',?)", output, project, op, eventAt)
	run(t, tx, "INSERT INTO ai.model(id,name,document,created_at) VALUES(?,'synthetic analytics model','{}',?)", model, eventAt)
	run(t, tx, "INSERT INTO data_center.verified_cash_receipt(id,scope_id,provider,external_id,kind,currency,minor_amount,occurred_at,statement_sha256) VALUES(?,?,'fixture',?,'payment','CNY',101,?,repeat('c',64))", payment, a.ScopeID, payment.String(), eventAt)
	run(t, tx, "INSERT INTO identity.announcement(id,version,draft,created_by,updated_by,created_at,updated_at) VALUES(?,1,'{}',?,?,?,?)", announcement, a.ID, a.ID, eventAt, eventAt)
	if err := dc.Publish(t.Context(), tx); err != nil {
		t.Fatal(err)
	}
	store := dc.Store{DB: tx, Clock: time.Now, Environment: "local"}
	q := url.Values{"zone": {"UTC"}, "from": {now.AddDate(0, 0, -1).Format("2006-01-02")}, "to": {now.Format("2006-01-02")}}
	for kind, id := range map[string]uuid.UUID{"registration": a.ID, "project": project, "operation": op, "output": output, "model": model, "cash": payment, "announcement": announcement} {
		q.Set("metric", kind)
		q.Set("lookup", id.String())
		report, err := store.Report(t.Context(), a, q)
		if err != nil {
			t.Fatal(kind, err)
		}
		payload, err := json.Marshal(report)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(payload), `"catalog":`) {
			t.Fatal("report returned the retired analytics catalog")
		}
		found := false
		for _, row := range report.Rows {
			if row.Kind == kind && row.Key == id.String() {
				if report.MetricLabel == "" || row.KindLabel != report.MetricLabel {
					t.Fatalf("receipt %s has label %q, want report metric label %q", kind, row.KindLabel, report.MetricLabel)
				}
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("missing %s authoritative receipt %s", kind, id)
		}
		q.Set("generation", strconv.FormatInt(report.Generation, 10))
	}
}
