package postgres

import (
	"context"
	"time"

	"gorm.io/gorm"
)

// EvaluateAlerts records one notification per completed observation window, even after redelivery.
func (c *Collector) EvaluateAlerts(ctx context.Context, now time.Time) error {
	return evaluateAlertWindow(c.db.WithContext(ctx), c.env, now)
}

// evaluateAlertWindow executes a PostgreSQL multi-CTE INSERT ... SELECT using
// date_bin, DISTINCT ON, and aggregate FILTER clauses, which GORM query builders cannot express.
func evaluateAlertWindow(db *gorm.DB, env string, now time.Time) error {
	return db.Exec(`WITH rule AS (
 SELECT *,date_bin(window_minutes*interval '1 minute',?::timestamptz,timestamptz '2000-01-01') AS ends
 FROM log_center.alert_policy WHERE environment=? AND enabled
 ), facts AS (
 SELECT DISTINCT ON(e.task_id) e.task_id,e.outcome FROM rule p JOIN log_center.event e ON e.environment=p.environment
 AND e.service='gateway' AND e.operation='provider.video_receipt' AND e.task_id IS NOT NULL AND e.outcome IN ('ok','error')
 AND e.occurred_at>=p.ends-p.window_minutes*interval '1 minute' AND e.occurred_at<p.ends ORDER BY e.task_id,e.occurred_at DESC,e.seq DESC
 ), counts AS (SELECT count(*) total,count(*) FILTER(WHERE outcome='error') failed FROM facts)
 INSERT INTO log_center.alert(environment,fingerprint,from_time,to_time,failed,total)
 SELECT p.environment,md5(concat_ws('|',p.environment,'gateway','provider.video_receipt','error','','')),p.ends-p.window_minutes*interval '1 minute',p.ends,c.failed,c.total
 FROM rule p CROSS JOIN counts c JOIN log_center.source_health h ON h.environment=p.environment AND h.service='gateway'
 WHERE NOT h.backlog AND h.checked_at>=p.ends-interval '1 minute' AND c.total>=p.min_tasks AND c.failed*100>=c.total*p.failure_percent ON CONFLICT DO NOTHING`, now, env).Error
}
