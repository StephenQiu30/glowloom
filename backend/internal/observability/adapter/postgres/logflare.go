package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

type progressMonitor interface {
	Source(service string, probe time.Time, backlog bool, rejected int)
}

type rawLog struct {
	Panic    bool       `json:"panic"`
	Instance *uuid.UUID `json:"instance_id"`
	Release  string     `json:"release_id"`
	ID       uuid.UUID  `json:"event_id"`
	Request  uuid.UUID  `json:"request_id"`
	At       time.Time  `json:"occurred_at"`
	Message  string     `json:"event_message"`
	Trace    string     `json:"trace_id"`
	Location string     `json:"location"`
	Status   int        `json:"status"`
	Drops    int64      `json:"source_drops"`
	Duration int64      `json:"duration_ms"`
}

var routeTemplate = regexp.MustCompile(`^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|TRACE|CONNECT|OTHER) (unmatched|/[a-zA-Z0-9_:/.*-]{0,190})$`)
var traceHex = regexp.MustCompile(`^[a-f0-9]{32}$`)

func (v rawLog) row(service, env string, now time.Time) (eventRow, bool) {
	receipt := domain.WebReceipt{ID: v.ID, Request: v.Request, At: v.At, Status: v.Status, Duration: v.Duration, Dropped: v.Drops, Instance: v.Instance, Release: v.Release}
	if v.Message != "glowloom.http" || !receipt.Valid(now) {
		return eventRow{}, false
	}
	event := eventRow{Environment: env, Service: service, SourceDrops: v.Drops, SourceKey: v.ID.String(), OccurredAt: v.At, RequestID: v.Request, DurationMS: v.Duration, StatusCode: v.Status, Operation: "bff.response", Outcome: "ok"}
	event.InstanceID = v.Instance
	if v.Release != "" {
		event.ReleaseID = &v.Release
	}
	if v.Status >= 500 || (service == "backend" && v.Panic) {
		event.Outcome = "error"
	} else if v.Status >= 400 {
		event.Outcome = "warn"
	}
	if service == "backend" {
		event.Operation = "http.request"
		if routeTemplate.MatchString(v.Location) {
			event.Location = v.Location
		}
		if traceHex.MatchString(v.Trace) {
			event.TraceID = &v.Trace
		}
	}
	return event, true
}

// RunLogflare reads the restricted views with a separate lazy pool. Failure cannot fail API readiness.
func (c *Collector) RunLogflare(ctx context.Context, dsn string, monitor progressMonitor) {
	for _, s := range []string{"web", "backend"} {
		monitor.Source(s, time.Time{}, true, 0)
	}
	if dsn == "" {
		return
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return
	}
	cfg.MaxConns = 2
	cfg.MinConns = 0
	cfg.ConnConfig.ConnectTimeout = 2 * time.Second
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return
	}
	defer pool.Close()
	for ctx.Err() == nil {
		delay := 2 * time.Second
		for _, service := range []string{"backend", "web"} {
			limit, cancel := context.WithTimeout(ctx, 3*time.Second)
			probe, full, rejected, readErr := c.projectLogflare(limit, pool, service)
			cancel()
			monitor.Source(service, probe, full || readErr != nil, rejected)
			if full && readErr == nil {
				delay = 50 * time.Millisecond
			}
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

const projectionBatch = 256

// The source transaction fence prevents a late commit from falling behind the cursor.
func (c *Collector) projectLogflare(ctx context.Context, pool *pgxpool.Pool, service string) (time.Time, bool, int, error) {
	var probe time.Time
	var full bool
	var rejected int
	err := c.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var leader bool
		var last struct {
			CheckedAt time.Time
			Backlog   bool
		}
		if err := tx.Raw("SELECT checked_at,backlog FROM log_center.source_health WHERE environment=? AND service=?", c.env, service).Scan(&last).Error; err != nil {
			return err
		}
		if err := tx.Raw("SELECT pg_try_advisory_xact_lock(hashtextextended(?,0))", "logflare/"+c.env+"/"+service).Scan(&leader).Error; err != nil || !leader {
			probe, full = last.CheckedAt, last.Backlog
			return err
		}
		var cur struct {
			SourceUUID string
			SeenTx     string
			SeenID     string
		}
		if err := tx.Raw("SELECT source_uuid::text,seen_tx::text,seen_id FROM log_center.logflare_cursor WHERE environment=? AND service=?", c.env, service).Scan(&cur).Error; err != nil {
			return err
		}
		if cur.SeenTx == "" {
			cur.SeenTx = "0"
		}
		rows, err := pool.Query(ctx, `SELECT source_uuid::text,ingest_tx::text,raw_id,payload FROM glowloom_read.events
   WHERE service=$1 AND environment=$4 AND (ingest_tx,raw_id)>($2::text::xid8,$3) AND ingest_tx<pg_snapshot_xmin(pg_current_snapshot())
   ORDER BY ingest_tx,raw_id LIMIT 256`, service, cur.SeenTx, cur.SeenID, c.env)
		if err != nil {
			return err
		}
		defer rows.Close()
		n := 0
		var drops int64
		now := time.Now().UTC()
		for rows.Next() {
			var source string
			var payload []byte
			if err := rows.Scan(&source, &cur.SeenTx, &cur.SeenID, &payload); err != nil {
				return err
			}
			if cur.SourceUUID != "" && cur.SourceUUID != source {
				return errors.New("logflare source binding changed")
			}
			cur.SourceUUID = source
			n++
			var event rawLog
			if err := json.Unmarshal(payload, &event); err != nil {
				rejected++
				continue
			}
			if event.Message == "glowloom.probe" && !event.At.After(now.Add(time.Second)) && event.At.After(probe) {
				probe = event.At
				continue
			}
			if event.At.Before(now.Add(-domain.Retention)) {
				continue
			}
			row, ok := event.row(service, c.env, now)
			if !ok {
				rejected++
				continue
			}
			inserted := tx.Table("log_center.event").Clauses(ignoreDuplicate()).Create(&row)
			if inserted.Error != nil {
				return inserted.Error
			}
			if inserted.RowsAffected > 0 {
				drops += row.SourceDrops
			} else {
				// Replayed identical events are harmless. Preserve conflicting identity reuse as a diagnostic.
				if err := tx.Exec(`INSERT INTO log_center.event(environment,service,source_key,occurred_at,operation,outcome,request_id,trace_id,location)
     SELECT environment,service,source_key,clock_timestamp(),'ingest.identity_conflict','error',request_id,trace_id,location FROM log_center.event
     WHERE environment=? AND service=? AND source_key=? AND operation=? AND
     (request_id,status_code,duration_ms,occurred_at,location,trace_id,source_drops,instance_id,release_id,outcome) IS DISTINCT FROM (?::uuid,?::integer,?::bigint,?::timestamptz,?::text,?::text,?::bigint,?::uuid,?::text,?::text) ON CONFLICT DO NOTHING`, c.env, service, row.SourceKey, row.Operation, row.RequestID, row.StatusCode, row.DurationMS, row.OccurredAt, row.Location, row.TraceID, row.SourceDrops, row.InstanceID, row.ReleaseID, row.Outcome).Error; err != nil {
					return err
				}
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if n == 0 {
			probe = last.CheckedAt
			if last.Backlog {
				return tx.Exec("UPDATE log_center.source_health SET backlog=false WHERE environment=? AND service=?", c.env, service).Error
			}
			return nil
		}
		full = n == projectionBatch
		if err := tx.Exec(`INSERT INTO log_center.logflare_cursor(environment,service,source_uuid,seen_tx,seen_id) VALUES(?,?,?::uuid,?::xid8,?)
    ON CONFLICT(environment,service) DO UPDATE SET seen_tx=excluded.seen_tx,seen_id=excluded.seen_id`, c.env, service, cur.SourceUUID, cur.SeenTx, cur.SeenID).Error; err != nil {
			return err
		}
		if !probe.IsZero() {
			return tx.Exec(`INSERT INTO log_center.source_health(environment,service,checked_at,backlog,drops) VALUES(?,?,?,?,?)
   ON CONFLICT(environment,service) DO UPDATE SET checked_at=greatest(log_center.source_health.checked_at,excluded.checked_at),
   healthy_since=CASE WHEN log_center.source_health.checked_at<excluded.checked_at-interval '1 minute' OR log_center.source_health.backlog OR excluded.backlog OR excluded.drops>0 THEN excluded.checked_at ELSE log_center.source_health.healthy_since END,
   backlog=excluded.backlog,drops=log_center.source_health.drops+excluded.drops`, c.env, service, probe, full, drops+int64(rejected)).Error
		}
		return tx.Exec("UPDATE log_center.source_health SET backlog=?,drops=drops+? WHERE environment=? AND service=?", full, drops+int64(rejected), c.env, service).Error
	})
	if err != nil {
		return time.Time{}, false, 0, err
	}
	return probe, full, rejected, nil
}
