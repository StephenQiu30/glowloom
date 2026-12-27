package analytics_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"go.uber.org/zap"

	dc "github.com/StephenQiu30/glowloom-server/backend/internal/datacenter"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

func TestMonitoringIsolationAndGrain(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Now().UTC()
	a := seedActor(t, tx, now, uuid.New())
	other := seedActor(t, tx, now, uuid.New())
	s := dc.Store{DB: tx, Clock: time.Now, Environment: "local"}
	q := url.Values{"group": {"endpoint"}, "actor": {a.ID.String()}}
	if _, err := s.Monitoring(t.Context(), a, q); !errors.Is(err, identity.ErrForbidden) {
		t.Fatalf("non-admin: %v", err)
	}
	run(t, tx, `UPDATE identity."user" SET platform_role='platform_admin' WHERE id=?`, a.ID)
	a.PlatformRole = "platform_admin"
	for i, id := range []uuid.UUID{a.ID, a.ID, other.ID, a.ID} {
		env := "local"
		if i == 3 {
			env = "other"
		}
		run(t, tx, `INSERT INTO data_center.activity(environment,actor_id,at,kind,screen,endpoint,status,elapsed_ms) VALUES(?,?,?,'http','canvas','GET /api/projects/:pid',?,?)`, env, id, now, []int{200, 500, 429, 200}[i], 10+i*100)
	}
	run(t, tx, `INSERT INTO data_center.activity(environment,actor_id,at,kind,screen,elapsed_ms) VALUES('local',?,?,'view','canvas',0),('local',?,?,'lcp','canvas',1200)`, a.ID, now, a.ID, now)
	run(t, tx, "SET LOCAL ROLE glowloom_app")
	report, err := s.Monitoring(t.Context(), a, q)
	if err != nil {
		t.Fatal(err)
	}
	if report.ActorName != "Synthetic analysis fixture" || report.Environment != "local" || report.Total.SuccessP95 == nil || *report.Total.SuccessP95 != 10 || report.Total.ErrorP95 == nil || *report.Total.ErrorP95 != 110 {
		t.Fatalf("actor or latency: %+v", report)
	}
	if report.FirstSample == nil || report.LastSample == nil || report.Total.HTTPSuccess == nil || *report.Total.HTTPSuccess != 50 || report.Total.Requests != 2 || report.Total.ServerErrors != 1 || report.Total.Views != 1 || report.Total.LCP == nil || *report.Total.LCP != 1200 || len(report.Rows) != 1 || report.Rows[0].Key != "GET /api/projects/:pid" || report.Rows[0].Requests != 2 {
		t.Fatalf("wrong attribution: %+v", report)
	}
	q = url.Values{"domain": {"http"}, "group": {"events"}, "actor": {a.ID.String()}}
	report, err = s.Monitoring(t.Context(), a, q)
	if err != nil || report.PeakQPS != 2 || report.Total.Views != 0 || report.Total.LCP != nil || len(report.Events) != 2 || report.Events[0].Kind != "http" || report.Events[1].Kind != "http" {
		t.Fatalf("non-http sample in requests: %+v %v", report, err)
	}
	q = url.Values{"domain": {"traffic"}, "group": {"actor"}, "endpoint": {"GET /api/projects/:pid"}}
	report, err = s.Monitoring(t.Context(), a, q)
	if err != nil || report.PeakQPS != 3 || len(report.Rows) != 2 || report.Total.Requests != 3 || report.Total.Views != 0 || report.Total.Limited != 1 {
		t.Fatalf("reverse drill: %+v %v", report, err)
	}
	for _, bad := range []url.Values{{"group": {"unknown"}}, {"domain": {"http"}, "group": {"device"}}, {"domain": {"http"}, "model": {"foo"}}, {"actor": {"not-a-uuid"}}, {"screen": {"canvas", "other"}}, {"hour": {"0"}}, {"group": {"calendar"}}, {"domain": {"credits"}, "group": {"calendar"}, "days": {"31"}}, {"domain": {"credits"}, "group": {"calendar"}, "year": {"9999"}}, {"group": {"events"}, "year": {"2024"}}, {"days": {"999"}}, {"group": {"model"}, "endpoint": {"GET /api/projects"}}} {
		if _, err = s.Monitoring(t.Context(), a, bad); err == nil {
			t.Errorf("accepted %v", bad)
		}
	}
	run(t, tx, "RESET ROLE")
	run(t, tx, `UPDATE identity."user" SET platform_role='creator' WHERE id=?`, a.ID)
	if _, err = s.Monitoring(t.Context(), a, q); !errors.Is(err, identity.ErrForbidden) {
		t.Fatalf("revoked: %v", err)
	}
}

func TestMonitoringSettlementAndAttempts(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Now().UTC()
	a := seedActor(t, tx, now, uuid.New())
	run(t, tx, `UPDATE identity."user" SET platform_role='platform_admin' WHERE id=?`, a.ID)
	a.PlatformRole = "platform_admin"
	s := dc.Store{DB: tx, Clock: time.Now, Environment: "local"}
	run(t, tx, `INSERT INTO ai.account(scope_id) VALUES(?) ON CONFLICT DO NOTHING`, a.ScopeID)
	m := uuid.New()
	run(t, tx, `INSERT INTO ai.model(id,name,document) VALUES(?,'monitor-fixture','{"capability":"image.generate"}')`, m)
	for i := 0; i < 2; i++ {
		id := uuid.New()
		run(t, tx, `INSERT INTO ai.request(id,scope_id,actor_id,origin,idempotency_key,input_hash,model_id,contract,stream,deadline,state,created_at,updated_at) VALUES(?,?,?,'canvas',?,repeat('a',64),?,'{}',false,?,'settled',?,?)`, id, a.ScopeID, a.ID, id.String(), m, now.Add(time.Minute), now.Add(-time.Second), now)
		run(t, tx, `INSERT INTO ai.money_event(id,scope_id,actor_id,request_id,event_key,kind,available_delta,held_delta,spent_delta,source_hash,created_at) VALUES(gen_random_uuid(),?,?,?,?,'settle',0,-80,80,repeat('b',64),?)`, a.ScopeID, a.ID, id, id.String(), now)
		if i == 1 {
			run(t, tx, `INSERT INTO ai.money_event(id,scope_id,actor_id,request_id,event_key,kind,available_delta,held_delta,spent_delta,source_hash,created_at) VALUES(gen_random_uuid(),?,?,?,?,'correction',80,0,-80,repeat('c',64),?)`, a.ScopeID, a.ID, id, "correct"+id.String(), now)
		}
	}
	// Different hours of the Shanghai leap day share a single credit cell.
	for _, timestamp := range []string{"2024-02-28T16:00:00Z", "2024-02-29T15:59:59Z", "2024-02-29T16:00:00Z", "2024-12-31T16:00:00Z"} {
		at, err := time.Parse(time.RFC3339, timestamp)
		if err != nil {
			t.Fatal(err)
		}
		id := uuid.New()
		run(t, tx, `INSERT INTO ai.request(id,scope_id,actor_id,origin,idempotency_key,input_hash,model_id,contract,stream,deadline,state,created_at,updated_at) VALUES(?,?,?,'canvas',?,repeat('a',64),?,'{}',false,?,'settled',?,?)`, id, a.ScopeID, a.ID, id.String(), m, at.Add(time.Minute), at.Add(-time.Second), at)
		run(t, tx, `INSERT INTO ai.money_event(id,scope_id,actor_id,request_id,event_key,kind,available_delta,held_delta,spent_delta,source_hash,created_at) VALUES(gen_random_uuid(),?,?,?,?,'settle',0,-10,10,repeat('b',64),?)`, a.ScopeID, a.ID, id, id.String(), at)
	}
	req := uuid.New()
	run(t, tx, `INSERT INTO ai.gateway_request(id,actor_id,scope_id,model_code,state,total_latency_ms) VALUES(?,?,?,'monitor-fixture','settled',3200)`, req, a.ID, a.ScopeID)
	run(t, tx, `INSERT INTO ai.gateway_attempt(id,request_id,attempt_no,state,ttft_ms,usage_json) VALUES(gen_random_uuid(),?,1,'failed_pre_send',0,'{}'),(gen_random_uuid(),?,2,'succeeded',450,'{"input_tokens":12,"output_tokens":3}')`, req, req)
	if err := dc.Publish(t.Context(), tx); err != nil {
		t.Fatal(err)
	}
	q := url.Values{"group": {"model"}, "actor": {a.ID.String()}, "domain": {"usage"}, "sort": {"spent"}}
	run(t, tx, `INSERT INTO data_center.grant_scope(actor_id,finance) VALUES(?,true)`, a.ID)
	run(t, tx, "SET LOCAL ROLE glowloom_app")
	report, err := s.Monitoring(t.Context(), a, q)
	if err != nil {
		t.Fatal(err)
	}
	v := report.Total
	if v.Calls != 3 || v.Attempts != 2 || v.Retries != 1 || v.Sent != 1 || v.TTFT == nil || *v.TTFT != 450 || v.Spent != "80" || v.Settlements != 1 || v.InputTokens == nil || *v.InputTokens != 12 || len(report.Rows) != 1 {
		t.Fatalf("usage %+v", report)
	}
	all, err := s.Monitoring(t.Context(), a, url.Values{"domain": {"all"}, "group": {"actor"}, "actor": {a.ID.String()}})
	if err != nil || all.Total.Tasks != 2 || all.Total.Completed != 2 || all.Total.Calls != 3 || all.Total.Spent != "80" || len(all.Rows) != 1 || all.Rows[0].Name == "" {
		t.Fatalf("cross domain %+v %v", all, err)
	}
	spaces, err := s.Monitoring(t.Context(), a, url.Values{"domain": {"usage"}, "group": {"scope"}, "actor": {a.ID.String()}, "search": {"个人空间"}})
	if err != nil || len(spaces.Rows) != 1 || spaces.Rows[0].Key != a.ScopeID.String() || spaces.Rows[0].Spent != "80" {
		t.Fatalf("payer lookup %+v %v", spaces, err)
	}
	q.Set("domain", "credits")
	q.Set("group", "calendar")
	q.Del("sort")
	report, err = s.Monitoring(t.Context(), a, q)
	if err != nil || len(report.Cells) != 1 || report.Cells[0].Spent != "80" || report.Cells[0].Day != now.In(time.FixedZone("Asia/Shanghai", 8*3600)).Format(time.DateOnly) || report.Cells[0].Events != 1 || len(report.Rows) != 0 {
		t.Fatalf("heatmap %+v %v", report, err)
	}
	q.Set("year", "2024")
	leap, err := s.Monitoring(t.Context(), a, q)
	if err != nil || leap.From != "2024-01-01" || leap.To != "2024-12-31" || len(leap.Cells) != 2 || leap.Cells[0].Day != "2024-02-29" || leap.Cells[0].Spent != "20" || leap.Cells[0].Events != 2 || leap.Cells[1].Day != "2024-03-01" || leap.Cells[1].Spent != "10" {
		t.Fatalf("calendar boundaries %+v %v", leap.Cells, err)
	}
	q.Del("year")
	q.Set("group", "events")
	q.Set("days", "1")
	q.Set("to", report.Cells[0].Day)
	report, err = s.Monitoring(t.Context(), a, q)
	if err != nil || len(report.Events) != 1 || report.Events[0].Request == "" || report.Events[0].Spent != "80" {
		t.Fatalf("settlement %+v %v", report, err)
	}
	run(t, tx, "RESET ROLE")
	run(t, tx, `UPDATE data_center.grant_scope SET scope_id=? WHERE actor_id=?`, uuid.New(), a.ID)
	run(t, tx, "SET LOCAL ROLE glowloom_app")
	if _, err = s.Monitoring(t.Context(), a, q); !errors.Is(err, identity.ErrForbidden) {
		t.Fatalf("revoked finance detail: %v", err)
	}
	aggregate, err := s.Monitoring(t.Context(), a, url.Values{"domain": {"credits"}, "group": {"calendar"}, "scope": {a.ScopeID.String()}})
	if err != nil || aggregate.Finance || len(aggregate.Rows) != 0 || len(aggregate.Events) != 0 || len(aggregate.Cells) != 1 || aggregate.Cells[0].Spent != "80" {
		t.Fatalf("aggregate without financial details %+v %v", aggregate, err)
	}
	for _, d := range []string{"all", "usage"} {
		redacted, e := s.Monitoring(t.Context(), a, url.Values{"domain": {d}, "actor": {a.ID.String()}, "group": {"events"}})
		if e != nil || redacted.Finance || redacted.Total.Spent != "0" || redacted.Total.Settlements != 0 || redacted.Total.Calls != 3 {
			t.Fatalf("unexpected financial totals %+v %v", redacted, e)
		}
		for _, event := range redacted.Events {
			if event.Kind == "credit" || event.Spent != "" {
				t.Fatalf("financial detail leak: %+v", event)
			}
		}
	}
}

func TestMonitoringPeriodAndPage(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Date(2026, 11, 4, 4, 15, 0, 0, time.UTC)
	a := seedActor(t, tx, now, uuid.New())
	run(t, tx, `UPDATE identity."user" SET platform_role='platform_admin' WHERE id=?`, a.ID)
	a.PlatformRole = "platform_admin"
	s := dc.Store{DB: tx, Clock: func() time.Time { return now }, Environment: "local"}
	run(t, tx, "SET LOCAL ROLE glowloom_app")
	run(t, tx, `INSERT INTO data_center.activity(environment,actor_id,at,kind,screen,endpoint,status,elapsed_ms)
	                SELECT 'local',?::uuid,?::timestamptz - i*interval '1 second','http','canvas','GET /api/projects',200,i FROM generate_series(1,26) AS i`, a.ID, now)
	for _, d := range []time.Duration{-23 * time.Hour, -25 * time.Hour, time.Hour} {
		run(t, tx, `INSERT INTO data_center.activity(environment,actor_id,at,kind,screen,endpoint,status,elapsed_ms)
	                 VALUES ('local',?,?,'http','canvas','GET /api/projects',500,250)`, a.ID, now.Add(d))
	}
	q := url.Values{"domain": {"http"}, "group": {"events"}, "actor": {a.ID.String()}, "days": {"1"}}
	r, err := s.Monitoring(t.Context(), a, q)
	if err != nil || !r.More || len(r.Events) != 25 || r.Total.Requests != 26 || r.Previous.Requests != 1 || r.Previous.ServerErrors != 1 || len(r.Trend) != 1 || r.Trend[0].Key != "12" || r.Total.P50 == nil || *r.Total.P50 != 13.5 {
		t.Fatalf("period %+v %v", r, err)
	}
	q.Set("page", "1")
	last, err := s.Monitoring(t.Context(), a, q)
	if err != nil || last.More || len(last.Events) != 1 || last.Total.Requests != 26 || !last.Events[0].At.Before(r.Events[24].At) {
		t.Fatalf("page %+v %v", last, err)
	}
}

func TestMonitoringCollectorFlush(t *testing.T) {
	tx := analyticsTransaction(t)
	a := seedActor(t, tx, time.Now().UTC(), uuid.New())
	run(t, tx, `UPDATE identity."user" SET platform_role='platform_admin' WHERE id=?`, a.ID)
	a.PlatformRole = "platform_admin"
	run(t, tx, "SET LOCAL ROLE glowloom_app")
	w := dc.NewCollector("local")
	s := dc.Store{DB: tx, Clock: time.Now, Environment: "local", Activity: w}
	r := gin.New()
	r.Use(w.Capture(), httpapi.Middleware("http://localhost"), func(c *gin.Context) { identityhttp.SetPrincipal(c, a) })
	g := r.Group("/api")
	g.POST("/analytics/activity", w.Signal)
	g.GET("/projects/:pid", func(c *gin.Context) { c.Status(http.StatusOK) })
	s.Register(g)
	send := func(method, path, body string, want int) {
		t.Helper()
		rr := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Glowloom-Screen", "canvas")
		req.Header.Set("Origin", "http://localhost")
		req.Header.Set("Idempotency-Key", uuid.NewString())
		r.ServeHTTP(rr, req)
		if rr.Code != want {
			t.Fatalf("%s returned %d %s", path, rr.Code, rr.Body.String())
		}
	}
	sample := uuid.NewString()
	for _, kind := range []string{"view", "view", "js_error"} {
		send(http.MethodPost, "/api/analytics/activity", `{"id":"`+sample+`","screen":"canvas","kind":"`+kind+`","device":"desktop"}`, http.StatusAccepted)
	}
	send(http.MethodGet, "/api/projects/private?secret=excluded", "", http.StatusOK)
	send(http.MethodGet, "/api/platform/data-center/monitoring?days=0", "", http.StatusUnprocessableEntity)
	// Cancel before starting to exercise the final, bounded drain without racing the fixture transaction.
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	w.Run(ctx, tx, zap.NewNop())
	report, err := s.Monitoring(t.Context(), a, url.Values{"domain": {"traffic"}, "group": {"events"}, "actor": {a.ID.String()}, "screen": {"canvas"}})
	if err != nil || report.Dropped != 0 || report.Queued != 0 || report.Total.Requests != 1 || report.Total.Views != 1 || report.Total.Visitors != 1 || report.Total.JSErrors != 1 || report.Total.JSErrorUsers != 1 || len(report.Events) != 3 {
		t.Fatalf("flush or deduplication: %+v %v", report, err)
	}
	for _, e := range report.Events {
		if e.Kind == "http" && (e.Request == "" || e.Endpoint != "GET /api/projects/:pid") {
			t.Fatalf("unbounded route: %+v", e)
		}
	}
}
