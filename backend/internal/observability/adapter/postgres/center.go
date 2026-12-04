package postgres

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"

	"gorm.io/gorm"

	identitypg "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

// Center evaluates scoped diagnostic queries and investigation commands.
type Center struct {
	mode  string
	db    *gorm.DB
	env   string
	clock func() time.Time
}

// NewCenter binds the read model to its deployment environment and clock.
func NewCenter(db *gorm.DB, env string, clock func() time.Time) *Center {
	return &Center{db: db, env: env, clock: clock, mode: "kafka"}
}

// SetMode configures the displayed collection state without changing access to historical events.
func (s *Center) SetMode(mode string) { s.mode = mode }

type access struct {
	Role    string
	ScopeID string
}

func (a access) audience() string {
	if a.ScopeID == "" {
		return "platform"
	}
	return a.ScopeID
}
func (s *Center) authorize(ctx context.Context, tx *gorm.DB, p identity.Principal) (access, error) {
	auth := identitypg.NewStore(tx)
	if p.PlatformRole == "platform_admin" {
		return access{Role: "platform"}, auth.CheckPlatformSession(ctx, p, s.clock)
	}
	if e := auth.CheckSession(ctx, p, s.clock); e != nil {
		return access{}, e
	}
	var a access
	r := tx.Raw("SELECT role,scope_id FROM log_center.read_grant(?,?)", p.ID, s.env).Scan(&a)
	if r.Error != nil {
		return a, r.Error
	}
	if r.RowsAffected != 1 {
		return a, identity.ErrForbidden
	}
	return a, nil
}
func (s *Center) visible(tx *gorm.DB, a access) *gorm.DB {
	q := tx.Table("log_center.event AS e").Where("e.environment=?", s.env)
	if a.ScopeID != "" {
		q = q.Where("e.scope_id=?", a.ScopeID)
	}
	switch a.Role {
	case "auditor":
		return q.Where("e.service='audit'")
	case "support":
		return q.Where("e.service IN ('gateway','worker','media','provider','agent')")
	default:
		return q.Where("e.service<>'audit'")
	}
}

const fingerprint = `md5(concat_ws('|',e.environment,e.service,e.operation,e.outcome,e.location,coalesce(e.status_code::text,'')))`
const sample = `coalesce(e.task_id::text,e.request_id::text,e.run_id::text,e.trace_id)`

func filter(q *gorm.DB, f domain.CenterFilter) *gorm.DB {
	q = q.Where("e.occurred_at>=? AND e.occurred_at<?", f.From, f.To)
	if f.Service != "" {
		q = q.Where("e.service=?", f.Service)
	}
	if f.Outcome != "" {
		q = q.Where("e.outcome=?", f.Outcome)
	}
	if f.MinMS > 0 {
		q = q.Where("e.duration_ms>=?", f.MinMS)
	}
	if f.Q != "" {
		q = q.Where("strpos(lower(e.service||' '||e.operation||' '||e.outcome||' '||e.location),?)>0", f.Q)
	}
	if f.Lookup != "" {
		if len(f.Lookup) == 32 {
			q = q.Where("e.trace_id=?", f.Lookup)
		} else {
			q = q.Where("(e.task_id=? OR e.request_id=? OR e.run_id=? OR e.attempt_id=?)", f.Lookup, f.Lookup, f.Lookup, f.Lookup)
		}
	}
	if f.Group != "" {
		q = q.Where(fingerprint+"=?", f.Group)
	}
	return q
}

type bookmark struct {
	Snapshot string
	Time     time.Time
	Seq      int64
	Binding  string
}

func sign(key string, payload []byte) []byte {
	h := hmac.New(sha256.New, []byte(key))
	h.Write(payload)
	return h.Sum(nil)
}
func encode(key string, c bookmark) string {
	p, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(append(sign(key, p), p...))
}
func decode(key, token, binding string) (bookmark, error) {
	var b bookmark
	p, e := base64.RawURLEncoding.DecodeString(token)
	if e != nil || len(p) <= 32 || !hmac.Equal(p[:32], sign(key, p[32:])) || json.Unmarshal(p[32:], &b) != nil || b.Binding != binding {
		return b, domain.ErrInvalidFilter
	}
	return b, nil
}

// Read rechecks the live session and grants inside the query transaction.
func (s *Center) Read(ctx context.Context, p identity.Principal, f domain.CenterFilter, export bool) (domain.CenterPage, error) {
	out := domain.CenterPage{From: f.From, To: f.To, Environment: s.env, RetainedFrom: s.clock().UTC().Add(-domain.Retention), Events: []domain.CenterEvent{}, Issues: []domain.CenterIssue{}, Sources: []domain.CenterSource{}}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, e := s.authorize(ctx, tx, p)
		if e != nil {
			return e
		}
		out.Role = a.Role
		if f.Environment != "" && f.Environment != s.env {
			return domain.ErrNotFound
		}
		f.Environment = s.env
		if a.Role == "support" && (export || f.Q != "" || f.MinMS > 0 || f.Group != "") {
			return identity.ErrForbidden
		}
		if a.Role == "support" && f.Lookup == "" {
			return nil
		}
		if export && a.Role == "auditor" {
			return identity.ErrForbidden
		}
		var key string
		if e = tx.Raw("SELECT secret::text FROM log_center.cursor_key").Scan(&key).Error; e != nil {
			return e
		}
		if key == "" {
			return gorm.ErrInvalidData
		}
		token := f.Cursor
		f.Cursor = ""
		buf, _ := json.Marshal(f)
		binding := strings.Join([]string{string(buf), p.ID.String(), p.SessionID.String(), a.Role, a.audience(), s.env}, "/")
		b := bookmark{Binding: binding}
		if token != "" {
			b, e = decode(key, token, binding)
			if e != nil {
				return e
			}
		} else if e = tx.Raw("SELECT pg_current_snapshot()::text").Scan(&b.Snapshot).Error; e != nil {
			return e
		}
		entry := b
		out.Anchor = encode(key, entry)
		visible := func() *gorm.DB {
			return s.visible(tx, a).Where("(pg_visible_in_snapshot(e.insert_tx,?::pg_snapshot) OR e.insert_tx=pg_current_xact_id_if_assigned()) AND e.occurred_at>=?", b.Snapshot, out.RetainedFrom)
		}
		eventsFilter := f
		if f.Lookup != "" {
			eventsFilter.Lookup = ""
		}
		q := filter(visible(), eventsFilter)
		if f.Lookup != "" {
			match := "(e.task_id=? OR e.request_id=? OR e.run_id=? OR e.attempt_id=?)"
			args := []any{f.Lookup, f.Lookup, f.Lookup, f.Lookup}
			if len(f.Lookup) == 32 {
				match = "e.trace_id=?"
				args = []any{f.Lookup}
			}
			tasks := visible().Where(match, args...).Where("e.task_id IS NOT NULL AND e.occurred_at>=? AND e.occurred_at<?", f.From, f.To).Select("e.task_id")
			q = q.Where("("+match+" OR e.task_id IN (?))", append(args, tasks)...)
		}
		if !export && a.Role != "support" {
			interval := 3600
			switch span := f.To.Sub(f.From); {
			case span <= 2*time.Hour:
				interval = 300
			case span > 48*time.Hour:
				interval = 21600
			}
			out.Analysis = &domain.CenterAnalysis{IntervalSeconds: interval, Buckets: []domain.CenterBucket{}}
			// Fork the filtered snapshot before the pagination predicate and row limit.
			counts := q.Session(&gorm.Session{}).Select(
				"date_bin(make_interval(secs => ?), e.occurred_at, ?::timestamptz) AS start, e.service, e.outcome, count(*) AS events",
				interval, f.From).Group("1,2,3").Order("1,2,3")
			if err := counts.Scan(&out.Analysis.Buckets).Error; err != nil {
				return err
			}
		}
		if b.Seq != 0 {
			q = q.Where("(e.occurred_at,e.seq)<(?,?)", b.Time, b.Seq)
		}
		cols := "e.seq,e.occurred_at,e.service,e.operation,e.outcome,e.task_id,e.attempt_number"
		if a.Role != "support" {
			cols += ",e.request_id,e.run_id,e.attempt_id,e.trace_id,e.duration_ms,e.location,e.status_code,e.instance_id,e.release_id"
		}
		const size = 50
		if e = q.Select(cols).Order("e.occurred_at DESC,e.seq DESC").Limit(size + 1).Scan(&out.Events).Error; e != nil {
			return e
		}
		if len(out.Events) > size {
			out.Events = out.Events[:size]
			last := out.Events[size-1]
			b.Time = last.OccurredAt
			b.Seq = last.Seq
			out.Cursor = encode(key, b)
		}
		if export {
			ids := make([]int64, 0, len(out.Events))
			for _, event := range out.Events {
				ids = append(ids, event.Seq)
			}
			encoded, _ := json.Marshal(ids)
			return tx.Exec("INSERT INTO log_center.action(environment,actor_id,audience,fingerprint,action,revision,observed_from,observed_to,exported_events) VALUES(?,?,?,?,'export',0,?,?,?::jsonb)", s.env, p.ID, a.audience(), f.Group, f.From, f.To, string(encoded)).Error
		}
		if f.Group != "" && (a.Role == "platform" || a.Role == "oncall") {
			if e = tx.Raw("SELECT action,at,actor_id,observed_from,observed_to,successes,required_successes FROM log_center.action WHERE environment=? AND audience=? AND fingerprint=? AND action<>'export' ORDER BY revision DESC LIMIT 30", s.env, a.audience(), f.Group).Scan(&out.History).Error; e != nil {
				return e
			}
		}
		if f.MinMS > 0 && (a.Role == "platform" || a.Role == "oncall") {
			slow := filter(visible(), f).Where(sample + " IS NOT NULL").Select("e.service,e.operation,e.location," + sample + " AS sample").Order("e.duration_ms DESC,e.seq DESC").Limit(1)
			fast := visible().Where("e.occurred_at>=? AND e.occurred_at<? AND e.duration_ms<? AND (e.outcome='ok' OR e.operation='queue.claimed')", f.From, f.To, f.MinMS).Select("e.service,e.operation,e.location," + sample + " AS comparison,e.occurred_at,e.seq")
			var pair domain.CenterSlowPair
			r := tx.Raw("SELECT s.operation,s.sample,c.comparison FROM (?) s LEFT JOIN LATERAL (SELECT comparison FROM (?) x WHERE x.service=s.service AND x.operation=s.operation AND x.location=s.location AND x.comparison<>s.sample ORDER BY x.occurred_at DESC,x.seq DESC LIMIT 1)c ON true", slow, fast).Scan(&pair)
			if r.Error != nil {
				return r.Error
			}
			if r.RowsAffected == 1 {
				out.Slow = &pair
			}
		}
		if a.Role != "support" && a.Role != "auditor" {
			if e = s.issues(tx, visible, f, a, &out); e != nil {
				return e
			}
		}
		if a.Role == "platform" && f.Lookup == "" && f.Group == "" && f.Q == "" && f.Service == "" && f.Outcome == "" {
			if e := tx.Raw("SELECT fingerprint,from_time,to_time,failed,total FROM log_center.alert WHERE environment=? AND to_time>=? AND to_time<=? ORDER BY to_time DESC LIMIT 5", s.env, f.From, f.To).Scan(&out.Alerts).Error; e != nil {
				return e
			}
		}
		if a.Role == "platform" || a.Role == "oncall" || a.Role == "auditor" {
			return s.coverage(tx, a, &out)
		}
		return nil
	})
	return out, err
}
func (s *Center) issues(tx *gorm.DB, visible func() *gorm.DB, f domain.CenterFilter, a access, out *domain.CenterPage) error {
	groups := filter(visible(), f).Where("e.outcome IN ('error','timeout','unknown')").Select(fingerprint + ` AS fingerprint,e.service,e.operation,e.outcome,e.location,
 count(*) AS events,count(DISTINCT e.task_id) AS tasks,count(DISTINCT e.attempt_id) AS attempts,min(e.occurred_at) AS first_at,max(e.occurred_at) AS last_at,
 (array_agg(` + sample + ` ORDER BY e.occurred_at DESC,e.seq DESC))[1] AS sample`).Group(fingerprint + ",e.service,e.operation,e.outcome,e.location")
	success := visible().Where("e.outcome='ok' AND e.occurred_at>=? AND e.occurred_at<?", f.From, f.To).Select("e.service,e.operation,e.location," + sample + " AS comparison,e.occurred_at,e.seq")
	return tx.Raw(`SELECT g.*,i.owner_id,i.revision,CASE WHEN i.state='resolved' AND g.last_at>i.changed_at THEN 'reopened' ELSE coalesce(i.state,'new') END AS state,c.comparison
 FROM (?) g LEFT JOIN log_center.investigation i ON i.environment=? AND i.audience=? AND i.fingerprint=g.fingerprint
 LEFT JOIN LATERAL (SELECT comparison FROM (?) ok WHERE ok.service=g.service AND ok.operation=g.operation AND ok.location=g.location AND comparison IS NOT NULL ORDER BY occurred_at DESC,seq DESC LIMIT 1)c ON true
 ORDER BY g.tasks DESC,g.events DESC,g.last_at DESC,g.fingerprint LIMIT 30`, groups, s.env, a.audience(), success).Scan(&out.Issues).Error
}
func (s *Center) coverage(tx *gorm.DB, a access, out *domain.CenterPage) error {
	catalog, _ := json.Marshal(domain.Sources)
	latest := s.visible(tx, a).Where("e.service=x.service").Select("e.indexed_at").Order("e.indexed_at DESC").Limit(1)
	return tx.Raw(`SELECT x.service,h.checked_at,last_event.indexed_at,
 CASE WHEN ?='off' THEN 'disabled' WHEN h.checked_at IS NULL THEN 'missing' WHEN h.checked_at<? THEN 'stale' WHEN h.backlog THEN 'lagging' ELSE 'healthy' END AS status,
 CASE WHEN ? THEN coalesce(h.drops,0) ELSE 0 END AS drops
 FROM json_array_elements_text(?::json) WITH ORDINALITY AS x(service,ord)
 LEFT JOIN log_center.source_health h ON h.environment=? AND h.service=x.service
 LEFT JOIN LATERAL (?) AS last_event ON true
 WHERE (x.service='audit')=? ORDER BY x.ord`, s.mode, s.clock().Add(-time.Minute), a.Role == "platform", string(catalog), s.env, latest, a.Role == "auditor").Scan(&out.Sources).Error
}
