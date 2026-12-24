package postgres

import (
	"context"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

func requestRow(event domain.RequestEvent, env string, now time.Time) (eventRow, bool) {
	if (event.Source != "backend" && event.Source != "web") || !event.Valid(now) {
		return eventRow{}, false
	}
	event = event.SafeFields()
	row := eventRow{
		Environment: env, Service: event.Source, SourceKey: event.ID.String(),
		Operation: "bff.response", Outcome: "ok", Location: event.Location,
		InstanceID: event.Instance, OccurredAt: event.At, RequestID: event.Request,
		StatusCode: event.Status, DurationMS: event.Duration, SourceDrops: event.Dropped,
	}
	if event.Release != "" {
		row.ReleaseID = &event.Release
	}
	if event.Trace != "" {
		row.TraceID = &event.Trace
	}
	if event.Source == "backend" {
		row.Operation = "http.request"
	}
	if event.Status >= 500 || (event.Source == "backend" && event.Panic) {
		row.Outcome = "error"
	} else if event.Status >= 400 {
		row.Outcome = "warn"
	}
	return row, true
}

// recordRequestIdentityConflict inserts an ingest.identity_conflict row via
// self-table INSERT ... SELECT with PostgreSQL tuple IS DISTINCT FROM, which GORM cannot express.
func recordRequestIdentityConflict(tx *gorm.DB, env string, row eventRow) (bool, error) {
	r := tx.Exec(`INSERT INTO log_center.event(environment,service,source_key,occurred_at,operation,outcome,request_id,trace_id,location)
 SELECT environment,service,source_key,clock_timestamp(),'ingest.identity_conflict','error',request_id,trace_id,location FROM log_center.event
 WHERE environment=? AND service=? AND source_key=? AND operation=? AND
 (request_id,status_code,duration_ms,occurred_at,location,trace_id,source_drops,instance_id,release_id,outcome) IS DISTINCT FROM (?::uuid,?::integer,?::bigint,?::timestamptz,?::text,?::text,?::bigint,?::uuid,?::text,?::text) ON CONFLICT DO NOTHING`,
		env, row.Service, row.SourceKey, row.Operation, row.RequestID, row.StatusCode, row.DurationMS, row.OccurredAt, row.Location, row.TraceID, row.SourceDrops, row.InstanceID, row.ReleaseID, row.Outcome)
	return r.RowsAffected > 0, r.Error
}

// StoreRequest atomically persists an idempotent projection and its source coverage.
func (c *Collector) StoreRequest(ctx context.Context, event domain.RequestEvent) error {
	row, ok := requestRow(event, c.env, time.Now())
	if !ok {
		return domain.ErrInvalidFilter
	}
	conflict := false
	err := c.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Table("log_center.event").Clauses(clause.OnConflict{DoNothing: true}).Create(&row)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected > 0 {
			return health(tx, c.env, row.Service, time.Since(row.OccurredAt) > time.Minute, row.SourceDrops)
		}
		var err error
		conflict, err = recordRequestIdentityConflict(tx, c.env, row)
		return err
	})
	if err == nil && conflict {
		return domain.ErrConflict
	}
	return err
}
