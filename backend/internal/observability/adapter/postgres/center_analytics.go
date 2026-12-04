package postgres

import (
	"context"
	"time"

	"gorm.io/gorm"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

// Analytics aggregates API, gateway and worker call volume, outcomes and latency percentiles.
func (s *Center) Analytics(ctx context.Context, p identity.Principal, f domain.CenterFilter) (domain.CenterCallAnalytics, error) {
	out := domain.CenterCallAnalytics{
		Environment:  s.env,
		From:         f.From,
		To:           f.To,
		RetainedFrom: s.clock().UTC().Add(-domain.Retention),
		Timeline:     []domain.CenterCallBucket{},
		Services:     []domain.CenterCallServiceStat{},
		Endpoints:    []domain.CenterCallEndpointStat{},
		StatusCodes:  []domain.CenterCallStatusStat{},
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, e := s.authorize(ctx, tx, p)
		if e != nil {
			return e
		}
		if a.Role == "support" {
			return identity.ErrForbidden
		}
		out.Role = a.Role
		if f.Environment != "" && f.Environment != s.env {
			return domain.ErrNotFound
		}
		f.Environment = s.env

		var snapshot string
		if e = tx.Raw("SELECT pg_current_snapshot()::text").Scan(&snapshot).Error; e != nil {
			return e
		}

		interval := 3600
		switch span := f.To.Sub(f.From); {
		case span <= 2*time.Hour:
			interval = 300
		case span > 48*time.Hour:
			interval = 21600
		}
		out.IntervalSeconds = interval

		base := func() *gorm.DB {
			visible := s.visible(tx, a).Where(
				"(pg_visible_in_snapshot(e.insert_tx,?::pg_snapshot) OR e.insert_tx=pg_current_xact_id_if_assigned()) AND e.occurred_at>=?",
				snapshot, out.RetainedFrom,
			)
			return filter(visible, f)
		}

		if e = base().Session(&gorm.Session{}).Select(`
			count(*) AS total_calls,
			count(*) FILTER (WHERE e.outcome IN ('ok','info')) AS ok_calls,
			count(*) FILTER (WHERE e.outcome IN ('error','unknown')) AS error_calls,
			count(*) FILTER (WHERE e.outcome='timeout') AS timeout_calls,
			count(*) FILTER (WHERE e.outcome='warn') AS warn_calls,
			count(DISTINCT e.service) AS active_services,
			avg(e.duration_ms)::double precision AS avg_duration_ms,
			percentile_cont(0.95) WITHIN GROUP (ORDER BY e.duration_ms) FILTER (WHERE e.duration_ms IS NOT NULL) AS p95_duration_ms
		`).Scan(&out.Summary).Error; e != nil {
			return e
		}

		if e = base().Session(&gorm.Session{}).Select(`
			date_bin(make_interval(secs => ?), e.occurred_at, ?::timestamptz) AS start,
			count(*) AS total,
			count(*) FILTER (WHERE e.outcome IN ('ok','info')) AS ok,
			count(*) FILTER (WHERE e.outcome IN ('error','unknown')) AS error,
			count(*) FILTER (WHERE e.outcome='timeout') AS timeout,
			avg(e.duration_ms)::double precision AS avg_duration_ms,
			percentile_cont(0.95) WITHIN GROUP (ORDER BY e.duration_ms) FILTER (WHERE e.duration_ms IS NOT NULL) AS p95_duration_ms
		`, interval, f.From).Group("start").Order("start ASC").Scan(&out.Timeline).Error; e != nil {
			return e
		}

		if e = base().Session(&gorm.Session{}).Select(`
			e.service,
			count(*) AS calls,
			count(*) FILTER (WHERE e.outcome IN ('ok','info')) AS ok_calls,
			count(*) FILTER (WHERE e.outcome IN ('error','unknown')) AS error_calls,
			count(*) FILTER (WHERE e.outcome='timeout') AS timeout_calls,
			avg(e.duration_ms)::double precision AS avg_duration_ms,
			percentile_cont(0.95) WITHIN GROUP (ORDER BY e.duration_ms) FILTER (WHERE e.duration_ms IS NOT NULL) AS p95_duration_ms
		`).Group("e.service").Order("calls DESC, e.service ASC").Scan(&out.Services).Error; e != nil {
			return e
		}

		if e = base().Session(&gorm.Session{}).Select(`
			e.service,
			e.operation,
			e.location,
			count(*) AS calls,
			count(*) FILTER (WHERE e.outcome IN ('ok','info')) AS ok_calls,
			count(*) FILTER (WHERE e.outcome IN ('error','unknown')) AS error_calls,
			count(*) FILTER (WHERE e.outcome='timeout') AS timeout_calls,
			avg(e.duration_ms)::double precision AS avg_duration_ms,
			percentile_cont(0.95) WITHIN GROUP (ORDER BY e.duration_ms) FILTER (WHERE e.duration_ms IS NOT NULL) AS p95_duration_ms,
			max(e.occurred_at) AS last_seen_at
		`).Group("e.service, e.operation, e.location").Order("calls DESC, last_seen_at DESC").Limit(30).Scan(&out.Endpoints).Error; e != nil {
			return e
		}

		return base().Session(&gorm.Session{}).Select(`
			CASE
				WHEN e.status_code IS NULL THEN 'internal'
				WHEN e.status_code BETWEEN 200 AND 299 THEN '2xx'
				WHEN e.status_code BETWEEN 300 AND 399 THEN '3xx'
				WHEN e.status_code BETWEEN 400 AND 499 THEN '4xx'
				WHEN e.status_code >= 500 THEN '5xx'
				ELSE 'other'
			END AS bucket,
			e.outcome,
			count(*) AS calls
		`).Group("bucket, e.outcome").Order("calls DESC, bucket ASC, e.outcome ASC").Scan(&out.StatusCodes).Error
	})
	return out, err
}
