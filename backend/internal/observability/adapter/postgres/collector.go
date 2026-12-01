// Package postgres persists bounded, allowlisted diagnostic projections.
package postgres

import (
	"context"

	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

// Collector ingests safe request completions and replays committed business receipts.
type Collector struct {
	instance uuid.UUID
	release  string
	db       *gorm.DB
	env      string
	queue    chan domain.DiagnosticRecord
	drops    atomic.Int64
}

// NewCollector allocates a bounded request queue for one API process.
func NewCollector(db *gorm.DB, env string) *Collector {
	return &Collector{instance: uuid.New(), release: domain.BuildRevision(), db: db, env: env, queue: make(chan domain.DiagnosticRecord, 4096)}
}

// Append enqueues completion metadata without waiting on database I/O.
func (c *Collector) Append(r domain.DiagnosticRecord) {
	r.ID = uuid.New()
	select {
	case c.queue <- r:
	default:
		c.drops.Add(1)
	}
}
func ignoreDuplicate() clause.OnConflict { return clause.OnConflict{DoNothing: true} }

type eventRow struct {
	InstanceID                                                    *uuid.UUID
	ReleaseID                                                     *string
	SourceDrops                                                   int64
	Environment, Service, SourceKey, Operation, Outcome, Location string
	OccurredAt                                                    time.Time
	RequestID                                                     uuid.UUID
	TraceID                                                       *string
	DurationMS                                                    int64
	StatusCode                                                    int
}

func (c *Collector) row(r domain.DiagnosticRecord) eventRow {
	outcome := "ok"
	if r.Status >= 500 || r.Panic {
		outcome = "error"
	} else if r.Status >= 400 {
		outcome = "warn"
	}
	id, _ := uuid.Parse(r.RequestID)
	e := eventRow{Environment: c.env, Service: "backend", SourceKey: r.ID.String(), Operation: "http.request", Outcome: outcome, Location: r.Method + " " + r.Route, OccurredAt: r.Timestamp, RequestID: id, DurationMS: int64(r.ElapsedMS), StatusCode: r.Status}
	e.InstanceID = &c.instance
	if c.release != "" {
		e.ReleaseID = &c.release
	}
	if r.TraceID != "" {
		e.TraceID = &r.TraceID
	}
	return e
}
func health(tx *gorm.DB, env, service string, backlog bool, drops int64) error {
	return tx.Exec(`INSERT INTO log_center.source_health(environment,service,checked_at,backlog,drops) VALUES(?,?,clock_timestamp(),?,?)
 ON CONFLICT(environment,service) DO UPDATE SET healthy_since=CASE WHEN log_center.source_health.checked_at < excluded.checked_at-interval '1 minute' OR log_center.source_health.backlog OR excluded.backlog OR excluded.drops>0 THEN excluded.checked_at ELSE log_center.source_health.healthy_since END,checked_at=excluded.checked_at,backlog=excluded.backlog,drops=log_center.source_health.drops+excluded.drops`, env, service, backlog, drops).Error
}

const sourceImport = `INSERT INTO log_center.event(environment,service,source_key,occurred_at,operation,outcome,scope_id,task_id,request_id,run_id,attempt_id,duration_ms,location,attempt_number)
 SELECT ?,f.service,f.source_key,f.occurred_at,f.operation,f.outcome,f.scope_id,f.task_id,f.request_id,f.run_id,f.attempt_id,f.duration_ms,f.location,f.attempt_number
 FROM log_center.source_fact f WHERE f.service=? AND f.occurred_at>=? AND f.occurred_at<=clock_timestamp()
 AND NOT EXISTS (SELECT 1 FROM log_center.event e WHERE e.environment=? AND e.service=f.service AND e.source_key=f.source_key AND e.operation=f.operation)
 ORDER BY f.occurred_at,f.source_key LIMIT 512 ON CONFLICT DO NOTHING`

// Import replays safe committed facts independently from the originating business transaction.
func (c *Collector) Import(ctx context.Context, service string, since time.Time) error {
	return c.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var leader bool
		if err := tx.Raw("SELECT pg_try_advisory_xact_lock(hashtextextended(?,0))", "log-import/"+c.env+"/"+service).Scan(&leader).Error; err != nil || !leader {
			return err
		}
		var backlog bool
		if err := tx.Raw("SELECT EXISTS(SELECT 1 FROM log_center.source_health WHERE environment=? AND service=? AND backlog)", c.env, service).Scan(&backlog).Error; err != nil {
			return err
		}
		if backlog {
			since = time.Now().Add(-domain.Retention)
		}
		r := tx.Exec(sourceImport, c.env, service, since, c.env)
		if r.Error != nil {
			return r.Error
		}
		return health(tx, c.env, service, r.RowsAffected == 512, 0)
	})
}
func (c *Collector) collectHTTP(ctx context.Context) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	batch := make([]eventRow, 0, 128)
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		for len(batch) < cap(batch) && len(c.queue) > 0 {
			batch = append(batch, c.row(<-c.queue))
		}
		n := c.drops.Load()
		limited, cancel := context.WithTimeout(ctx, 3*time.Second)
		err := c.db.WithContext(limited).Transaction(func(tx *gorm.DB) error {
			if len(batch) > 0 {
				if e := tx.Table("log_center.event").Clauses(ignoreDuplicate()).Create(&batch).Error; e != nil {
					return e
				}
			}
			return health(tx, c.env, "backend", len(c.queue) > 0, n)
		})
		cancel()
		if err == nil {
			batch = batch[:0]
			c.drops.Add(-n)
		}
	}
}

// Run periodically reconciles the entire retention window, including late commits and restarts.
func (c *Collector) Run(ctx context.Context) {
	c.run(ctx, true)
}

// RunFacts reconciles authoritative business receipts without recording a second HTTP copy.
func (c *Collector) RunFacts(ctx context.Context) { c.run(ctx, false) }

func (c *Collector) run(ctx context.Context, legacy bool) {
	if legacy {
		done := make(chan struct{})
		go func() { defer close(done); c.collectHTTP(ctx) }()
		defer func() { <-done }()
	}
	tick := time.NewTicker(4 * time.Second)
	defer tick.Stop()
	round := 0
	for ctx.Err() == nil {
		since := time.Now().Add(-2 * time.Minute)
		if round%15 == 0 {
			since = time.Now().Add(-domain.Retention)
		}
		for _, s := range domain.Sources {
			if s == "backend" || s == "web" {
				continue
			}
			limited, cancel := context.WithTimeout(ctx, 3*time.Second)
			_ = c.Import(limited, s, since)
			cancel()
		}
		if round%15 == 0 && ctx.Err() == nil {
			c.prune(ctx)
		}
		limited, done := context.WithTimeout(ctx, 3*time.Second)
		_ = c.EvaluateAlerts(limited, time.Now())
		done()
		round++
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// RunRetention expires historical diagnostics while collection is disabled.
func (c *Collector) RunRetention(ctx context.Context) {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for ctx.Err() == nil {
		c.prune(ctx)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func (c *Collector) prune(ctx context.Context) {
	limited, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	c.db.WithContext(limited).Exec(`DELETE FROM log_center.event WHERE seq IN (SELECT seq FROM log_center.event WHERE environment=? AND occurred_at<clock_timestamp()-interval '7 days' LIMIT 10000)`, c.env)
	c.db.WithContext(limited).Exec("DELETE FROM log_center.alert WHERE environment=? AND to_time<clock_timestamp()-interval '7 days'", c.env)
}

// StoreWeb accepts only metadata from the separately authenticated BFF emitter.
func (c *Collector) StoreWeb(ctx context.Context, input domain.WebReceipt) error {
	id, request, at, status, duration, dropped := input.ID, input.Request, input.At, input.Status, input.Duration, input.Dropped
	if !input.Valid(time.Now()) {
		return domain.ErrInvalidFilter
	}
	outcome := "ok"
	if status >= 500 {
		outcome = "error"
	} else if status >= 400 {
		outcome = "warn"
	}
	row := eventRow{Environment: c.env, Service: "web", SourceKey: id.String(), OccurredAt: at, Operation: "bff.response", Outcome: outcome, RequestID: request, DurationMS: duration, StatusCode: status}
	conflict := false
	row.InstanceID = input.Instance
	row.SourceDrops = dropped
	if input.Release != "" {
		row.ReleaseID = &input.Release
	}
	err := c.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Table("log_center.event").Clauses(ignoreDuplicate()).Create(&row)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			var same bool
			if err := tx.Raw(`SELECT EXISTS(SELECT 1 FROM log_center.event WHERE environment=? AND service='web' AND source_key=? AND request_id=? AND status_code=? AND duration_ms=? AND occurred_at=? AND source_drops=? AND instance_id IS NOT DISTINCT FROM ?::uuid AND release_id IS NOT DISTINCT FROM ?::text)`, c.env, id.String(), request, status, duration, at, dropped, row.InstanceID, row.ReleaseID).Scan(&same).Error; err != nil {
				return err
			}
			if same {
				return nil
			}
			conflict = true
			return tx.Exec("INSERT INTO log_center.event(environment,service,source_key,occurred_at,operation,outcome) VALUES(?,'web',?,clock_timestamp(),'ingest.identity_conflict','error') ON CONFLICT DO NOTHING", c.env, id.String()).Error
		}
		return health(tx, c.env, "web", false, dropped)
	})
	if err == nil && conflict {
		return domain.ErrConflict
	}
	return err
}
