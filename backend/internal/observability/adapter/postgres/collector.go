// Package postgres persists bounded, allowlisted diagnostic projections.
package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

// Collector ingests safe request completions and replays committed business receipts.
type Collector struct {
	db  *gorm.DB
	env string
}

// NewCollector binds the diagnostic index to one deployment environment.
func NewCollector(db *gorm.DB, env string) *Collector { return &Collector{db: db, env: env} }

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

// RunFacts reconciles authoritative business receipts and expires stale diagnostics.
func (c *Collector) RunFacts(ctx context.Context) {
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

// OutboxBacklog counts outstanding deliveries, including those temporarily leased.
func (c *Collector) OutboxBacklog(ctx context.Context) (int64, float64, error) {
	var count int64
	var oldest float64
	err := c.db.WithContext(ctx).Raw(`SELECT count(*), coalesce(greatest(0,extract(epoch FROM now()-min(create_time))),0)
 FROM infra.outbox WHERE published_at IS NULL AND dead_lettered_at IS NULL AND NOT is_delete`).Row().Scan(&count, &oldest)
	return count, oldest, err
}
