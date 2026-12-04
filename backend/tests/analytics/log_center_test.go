package analytics_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	centerhttp "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/http"
	centerpg "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

func TestLogCenterWorkflow(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	clock := func() time.Time { return now }
	env := "fixture"
	run(t, tx, "INSERT INTO log_center.recovery_policy VALUES(?,300,5)", env)
	ctx := t.Context()
	admin := seedActor(t, tx, now, uuid.New())
	admin.PlatformRole = "platform_admin"
	admin.PlatformEpoch = 2
	run(t, tx, `UPDATE identity."user" SET platform_role='platform_admin',platform_epoch=2 WHERE id=?`, admin.ID)
	support := seedActor(t, tx, now, uuid.New())
	foreign := seedActor(t, tx, now, uuid.New())
	run(t, tx, "INSERT INTO log_center.access_grant VALUES(?,?, 'support',?)", support.ID, env, support.ScopeID)
	own := seedProject(t, tx, support, support.ScopeID)
	other := seedProject(t, tx, foreign, foreign.ScopeID)
	op := seedOperation(t, tx, now, support, own, "failed")
	success := seedOperation(t, tx, now, support, own, "completed")
	hidden := seedOperation(t, tx, now, foreign, other, "failed")
	for _, x := range []struct {
		id, project uuid.UUID
		result      string
	}{{op, own, "timeout"}, {success, own, "ok"}, {hidden, other, "timeout"}} {
		run(t, tx, `INSERT INTO operation.provider_call(id,project_id,operation_id,attempt,action,provider_key,request_summary,outcome,latency_ms,region,create_time,update_time)VALUES(?,?,?,1,'submit','fixture','{"secret":"PRIVATE_BODY"}',?,CASE WHEN ?='timeout' THEN 1800 ELSE 40 END,'domestic',?,?)`, uuid.New(), x.project, x.id, x.result, x.result, now.Add(-time.Minute), now.Add(-time.Minute))
	}
	collector := centerpg.NewCollector(tx, env)
	for i := 0; i < 2; i++ {
		if e := collector.Import(ctx, "provider", now.Add(-time.Hour)); e != nil {
			t.Fatal(e)
		}
	}
	service := centerpg.NewCenter(tx, env, clock)
	filter := domain.CenterFilter{From: now.Add(-24 * time.Hour), To: now}
	read := func(p identity.Principal, f domain.CenterFilter) domain.CenterPage {
		t.Helper()
		out, e := service.Read(ctx, p, f, false)
		if e != nil {
			t.Fatal(e)
		}
		return out
	}
	slowFilter := filter
	slowFilter.MinMS = 1000
	slow := read(admin, slowFilter)
	if slow.Slow == nil || slow.Slow.Comparison != success.String() || len(slow.Events) != 2 {
		t.Fatalf("duration comparison: %+v", slow.Slow)
	}
	page := read(admin, filter)
	if len(page.Issues) != 1 || page.Issues[0].Tasks != 2 || page.Issues[0].Attempts != 2 || page.Issues[0].Comparison != success.String() {
		t.Fatalf("group/compare %+v", page.Issues)
	}
	f := filter
	f.Lookup = hidden.String()
	if len(read(support, f).Events) != 0 {
		t.Fatal("foreign task exposed")
	}
	f.Lookup = op.String()
	safe := read(support, f)
	if safe.Analysis != nil || len(safe.Events) != 1 || safe.Events[0].AttemptID != "" {
		t.Fatalf("support projection %+v", safe.Events)
	}
	if _, e := service.Read(ctx, support, f, true); !errors.Is(e, identity.ErrForbidden) {
		t.Fatal("support export", e)
	}
	if _, e := service.Read(ctx, foreign, filter, false); !errors.Is(e, identity.ErrForbidden) {
		t.Fatal("ungranted viewer", e)
	}
	g := page.Issues[0].Fingerprint
	cmd := domain.CenterCommand{Group: g, State: "investigating"}
	if e := service.Change(ctx, admin, cmd); e != nil {
		t.Fatal(e)
	}
	if e := service.Change(ctx, admin, cmd); !errors.Is(e, domain.ErrConflict) {
		t.Fatal("racing claim", e)
	}
	cmd.State = "verifying"
	cmd.Revision = 1
	if e := service.Change(ctx, admin, cmd); e != nil {
		t.Fatal(e)
	}
	now = now.Add(6 * time.Minute)
	cmd.State = "resolved"
	cmd.Revision = 2
	if e := service.Change(ctx, admin, cmd); !errors.Is(e, domain.ErrConflict) {
		t.Fatal("empty traffic resolved", e)
	}
	run(t, tx, "UPDATE log_center.source_health SET checked_at=? WHERE environment=? AND service='provider'", now, env)
	for i := 0; i < 5; i++ {
		run(t, tx, `INSERT INTO log_center.event(environment,service,source_key,occurred_at,operation,outcome,task_id)VALUES(?,'provider',?,?, 'provider.submit','ok',?)`, env, uuid.New().String(), now.Add(-time.Minute), uuid.New())
	}
	if e := service.Change(ctx, admin, cmd); e != nil {
		t.Fatal("recover with live traffic", e)
	}
	run(t, tx, `INSERT INTO log_center.event(environment,service,source_key,occurred_at,operation,outcome,task_id)VALUES(?,'provider',?,?, 'provider.submit','timeout',?)`, env, uuid.New().String(), now.Add(time.Second), op)
	now = now.Add(2 * time.Second)
	filter.To = now
	if out := read(admin, filter); out.Issues[0].State != "reopened" {
		t.Fatal("recurrence", out.Issues)
	}
	id, rid := uuid.New(), uuid.New()
	webAt := time.Now().UTC().Truncate(time.Second)
	for i := 0; i < 2; i++ {
		if e := collector.StoreRequest(ctx, domain.RequestEvent{Source: "web", WebReceipt: domain.WebReceipt{ID: id, Request: rid, At: webAt, Status: 503, Duration: 20}}); e != nil {
			t.Fatal(e)
		}
	}
	if e := collector.StoreRequest(ctx, domain.RequestEvent{Source: "web", WebReceipt: domain.WebReceipt{ID: id, Request: rid, At: webAt, Status: 200, Duration: 20}}); !errors.Is(e, domain.ErrConflict) {
		t.Fatal("conflicting id", e)
	}
	f = filter
	f.Lookup = op.String()
	r := gin.New()
	api := r.Group("/api", func(c *gin.Context) { c.Set("principal", support) })
	centerhttp.RegisterCenter(api, service, clock)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), "GET", "/api/platform/log-center?lookup="+op.String(), nil))
	if w.Code != 200 || bytes.Contains(w.Body.Bytes(), []byte("PRIVATE_BODY")) || bytes.Contains(w.Body.Bytes(), []byte("attempt_id")) {
		t.Fatalf("HTTP safe projection %d %s", w.Code, w.Body.String())
	}
	run(t, tx, "DELETE FROM log_center.access_grant WHERE account_id=?", support.ID)
	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), "GET", "/api/platform/log-center?lookup="+op.String(), nil))
	if w.Code != 403 {
		t.Fatal("revoked link", w.Code)
	}
}
func TestLogCenterSnapshotAndAlert(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	admin := seedActor(t, tx, now, uuid.New())
	admin.PlatformRole = "platform_admin"
	admin.PlatformEpoch = 2
	run(t, tx, `UPDATE identity."user" SET platform_role='platform_admin',platform_epoch=2 WHERE id=?`, admin.ID)
	service := centerpg.NewCenter(tx, "fixture", func() time.Time { return now })
	ctx := t.Context()
	from := now.Add(-time.Hour)
	f := domain.CenterFilter{From: from, To: now}
	for i := 0; i < 55; i++ {
		result := "ok"
		if i < 15 {
			result = "error"
		}
		run(t, tx, `INSERT INTO log_center.event(environment,service,source_key,occurred_at,operation,outcome,task_id)VALUES('fixture','gateway',?,?,'provider.video_receipt',?,?)`, uuid.New().String(), now.Truncate(time.Minute).Add(-30*time.Second), result, uuid.New())
	}
	run(t, tx, "INSERT INTO log_center.source_health(environment,service,checked_at,backlog,drops) VALUES('fixture','gateway',?,false,0)", now)
	run(t, tx, "INSERT INTO log_center.alert_policy VALUES('fixture',true,10,20,1)")
	collector := centerpg.NewCollector(tx, "fixture")
	for i := 0; i < 2; i++ {
		if e := collector.EvaluateAlerts(ctx, now); e != nil {
			t.Fatal(e)
		}
	}
	page, e := service.Read(ctx, admin, f, false)
	if e != nil || len(page.Events) != 50 || len(page.Alerts) != 1 || page.Alerts[0].Failed != 15 || page.Alerts[0].Total != 55 {
		t.Fatalf("alert/page %v %+v", e, page.Alerts)
	}
	var total, failures int64
	for _, bucket := range page.Analysis.Buckets {
		total += bucket.Events
		if bucket.Outcome == "error" {
			failures += bucket.Events
		}
	}
	if total != 55 || failures != 15 {
		t.Fatalf("full-window events %d, failures %d", total, failures)
	}
	if page.Alerts[0].Fingerprint != page.Issues[0].Fingerprint {
		t.Fatal("alert deep link mismatch")
	}
	f.Environment = page.Environment
	f.Cursor = page.Cursor
	next, e := service.Read(ctx, admin, f, false)
	if e != nil || len(next.Events) != 5 || next.Cursor != "" {
		t.Fatalf("cursor %v %d", e, len(next.Events))
	}
	if !reflect.DeepEqual(next.Analysis, page.Analysis) {
		t.Fatal("paging changed analysis")
	}
	f.Service = "backend"
	if _, e := service.Read(ctx, admin, f, false); !errors.Is(e, domain.ErrInvalidFilter) {
		t.Fatal("changed cursor", e)
	}
	b, _ := json.Marshal(next)
	if bytes.Contains(b, []byte("source_key")) {
		t.Fatal("private key exposed")
	}
}
func TestLogCenterGenerationReceiptTimeline(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	p := seedActor(t, tx, now, uuid.New())
	p.PlatformRole = "platform_admin"
	p.PlatformEpoch = 2
	run(t, tx, `UPDATE identity."user" SET platform_role='platform_admin',platform_epoch=2 WHERE id=?`, p.ID)
	model, cred, route, job, attempt := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	run(t, tx, "INSERT INTO ai.account(scope_id)VALUES(?)", p.ScopeID)
	run(t, tx, `INSERT INTO ai.model(id,name,document)VALUES(?,'fixture', '{"capability":"video.generate"}')`, model)
	run(t, tx, "INSERT INTO ai.quota(name,concurrency,requests_per_minute)VALUES(?,2,10)", job.String())
	run(t, tx, `INSERT INTO ai.credential(id,supplier_id,key_id,ciphertext)VALUES(?,?,'fixture','x')`, cred, uuid.New())
	run(t, tx, `INSERT INTO ai.route(id,model_id,credential_id,quota_group,priority,document)VALUES(?,?,?,?,1,'{}')`, route, model, cred, job.String())
	run(t, tx, `INSERT INTO ai.request(id,scope_id,actor_id,origin,idempotency_key,input_hash,model_id,contract,stream,deadline,state,created_at)VALUES(?,?,?,'fixture','key',repeat('0',64),?,'{"private":"NEVER_RETURN"}',false,now(),'pending',?)`, job, p.ScopeID, p.ID, model, now.Add(-10*time.Second))
	run(t, tx, `INSERT INTO ai.job(request_id,actor,created_at)VALUES(?,'{"private":"NEVER_RETURN"}',?)`, job, now.Add(-9*time.Second))
	run(t, tx, `INSERT INTO ai.attempt(id,request_id,number,route_id,credential_id,quota_group,contract,state,started_at,claimed_at)VALUES(?,?,1,?,?,?,'{}','pending',?,?)`, attempt, job, route, cred, job.String(), now.Add(-9*time.Second), now.Add(-4*time.Second))
	run(t, tx, `INSERT INTO ai.pending(request_id,attempt_id,task_id,receipt,created_at)VALUES(?,?,'NEVER_RETURN','{}',?)`, job, attempt, now.Add(-3*time.Second))
	run(t, tx, `INSERT INTO ai.attempt(id,request_id,number,route_id,credential_id,quota_group,contract,state,started_at)VALUES(?,?,2,?,?,?,'{}','ready',?)`, uuid.New(), job, route, cred, job.String(), now.Add(-time.Second))
	run(t, tx, "SET LOCAL ROLE glowloom_app")
	for pass := 0; pass < 2; pass++ {
		collector := centerpg.NewCollector(tx, "timeline")
		for _, source := range []string{"gateway", "worker", "media"} {
			if e := collector.Import(t.Context(), source, now.Add(-time.Hour)); e != nil {
				t.Fatal(e)
			}
		}
		if pass == 0 {
			run(t, tx, `UPDATE ai.attempt SET receipt='{"delivery_failed":true,"body":"NEVER_RETURN"}',digest=repeat('1',64),state='received' WHERE id=?`, attempt)
		}
	}
	clock := func() time.Time { return time.Now().UTC() }
	svc := centerpg.NewCenter(tx, "timeline", clock)
	out, e := svc.Read(t.Context(), p, domain.CenterFilter{Lookup: attempt.String(), From: now.Add(-time.Hour), To: clock()}, false)
	if e != nil {
		t.Fatal(e)
	}
	got := map[string]domain.CenterEvent{}
	for _, ev := range out.Events {
		got[ev.Operation] = ev
		if ev.TaskID != job.String() {
			t.Fatal("unrelated timeline", ev)
		}
	}
	q, up := got["queue.claimed"], got["provider.video_receipt"]
	if len(out.Events) != 7 || up.AttemptNumber == nil || *up.AttemptNumber != 1 || q.DurationMS == nil || *q.DurationMS != 5000 || up.DurationMS == nil || *up.DurationMS < 3000 || up.Outcome != "error" || up.AttemptID != attempt.String() {
		t.Fatalf("stage facts %+v", out.Events)
	}
	encoded, _ := json.Marshal(out)
	if bytes.Contains(encoded, []byte("NEVER_RETURN")) {
		t.Fatal("raw source data exposed")
	}
}

func TestLogCenterCallAnalytics(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	admin := seedActor(t, tx, now, uuid.New())
	admin.PlatformRole = "platform_admin"
	admin.PlatformEpoch = 2
	run(t, tx, `UPDATE identity."user" SET platform_role='platform_admin',platform_epoch=2 WHERE id=?`, admin.ID)
	run(t, tx, `INSERT INTO log_center.event(environment,service,source_key,occurred_at,operation,outcome,duration_ms,location,status_code) VALUES
		('calls','backend',?,'`+now.Add(-20*time.Minute).Format(time.RFC3339Nano)+`','http.request','ok',40,'GET /api/projects',200),
		('calls','backend',?,'`+now.Add(-15*time.Minute).Format(time.RFC3339Nano)+`','http.request','ok',80,'GET /api/projects',200),
		('calls','backend',?,'`+now.Add(-10*time.Minute).Format(time.RFC3339Nano)+`','http.request','error',320,'POST /api/ai/generations',502),
		('calls','provider',?,'`+now.Add(-5*time.Minute).Format(time.RFC3339Nano)+`','provider.invoke','timeout',1200,'seedance',NULL)`,
		uuid.New().String(), uuid.New().String(), uuid.New().String(), uuid.New().String())

	svc := centerpg.NewCenter(tx, "calls", func() time.Time { return now })
	report, err := svc.Analytics(t.Context(), admin, domain.CenterFilter{From: now.Add(-time.Hour), To: now})
	if err != nil {
		t.Fatal(err)
	}
	if report.Summary.TotalCalls != 4 || report.Summary.OkCalls != 2 || report.Summary.ErrorCalls != 1 || report.Summary.TimeoutCalls != 1 || report.Summary.ActiveServices != 2 {
		t.Fatalf("unexpected summary %+v", report.Summary)
	}
	if report.Summary.P95DurationMS == nil || *report.Summary.P95DurationMS < 1000 {
		t.Fatalf("unexpected p95 %+v", report.Summary.P95DurationMS)
	}
	if len(report.Services) != 2 || len(report.Endpoints) != 3 || len(report.Timeline) == 0 || len(report.StatusCodes) == 0 {
		t.Fatalf("unexpected breakdowns services=%d endpoints=%d timeline=%d statuses=%d",
			len(report.Services), len(report.Endpoints), len(report.Timeline), len(report.StatusCodes))
	}
	if report.Endpoints[0].Location != "GET /api/projects" || report.Endpoints[0].Calls != 2 {
		t.Fatalf("unexpected top endpoint %+v", report.Endpoints[0])
	}
}
