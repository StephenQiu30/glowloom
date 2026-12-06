// Package datacenter serves versioned administrative business analytics.
package datacenter

import (
	"context"
	"database/sql"
	"time"

	"go.uber.org/zap"
	"gorm.io/gorm"
)

// Publish serializes refreshes across replicas. One source snapshot closes superseded
// versions and opens replacements. A failed refresh leaves the last publication intact.
func Publish(ctx context.Context, db *gorm.DB) error {
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var acquired bool
		if err := tx.Raw("SELECT pg_try_advisory_xact_lock(724901883)").Scan(&acquired).Error; err != nil || !acquired {
			return err
		}
		var gen int64
		r := tx.Raw("INSERT INTO data_center.publication(as_of,metric_version) SELECT transaction_timestamp(),? WHERE NOT EXISTS (SELECT 1 FROM data_center.publication WHERE as_of>clock_timestamp()-interval '1 minute' AND metric_version=?) RETURNING id", Version, Version).Scan(&gen)
		if r.Error != nil || gen == 0 {
			return r.Error
		}
		if err := tx.Exec(`WITH incoming AS MATERIALIZED (SELECT * FROM data_center.source_fact),
    closed AS (UPDATE data_center.fact f SET until=? WHERE until IS NULL AND NOT EXISTS
    (SELECT 1 FROM incoming i WHERE i.kind=f.kind AND i.key=f.key AND
     ROW(i.at,i.scope_id,i.project_id,i.actor_id,i.task_id,i.model_id,i.origin,i.modality,i.status,i.currency,i.amount,i.model_name,i.organization_id,i.space_type,i.artifact_key,i.actor_name,i.project_name,i.canvas_id,i.canvas_name,i.usage_kind)
     IS NOT DISTINCT FROM ROW(f.at,f.scope_id,f.project_id,f.actor_id,f.task_id,f.model_id,f.origin,f.modality,f.status,f.currency,f.amount,f.model_name,f.organization_id,f.space_type,f.artifact_key,f.actor_name,f.project_name,f.canvas_id,f.canvas_name,f.usage_kind))
    RETURNING kind,key)
    INSERT INTO data_center.fact(kind,key,at,scope_id,project_id,actor_id,task_id,model_id,origin,modality,status,currency,amount,model_name,organization_id,space_type,artifact_key,actor_name,project_name,canvas_id,canvas_name,usage_kind,since)
    SELECT i.*,? FROM incoming i LEFT JOIN closed c USING(kind,key)
    WHERE c.key IS NOT NULL OR NOT EXISTS(SELECT 1 FROM data_center.fact f WHERE f.kind=i.kind AND f.key=i.key AND f.until IS NULL)`, gen, gen).Error; err != nil {
			return err
		}
		if err := tx.Where("expires_at < now()").Delete(&referenceRow{}).Error; err != nil {
			return err
		}
		if err := tx.Exec("DELETE FROM data_center.fact WHERE until <= (SELECT min(id) FROM data_center.publication WHERE as_of>=now()-interval '31 days')").Error; err != nil {
			return err
		}
		return tx.Exec(`DELETE FROM data_center.publication p WHERE p.as_of<now()-interval '31 days'
    AND NOT EXISTS(SELECT 1 FROM data_center.fact WHERE since=p.id)
    AND NOT EXISTS(SELECT 1 FROM data_center.fact WHERE until=p.id)
    AND NOT EXISTS(SELECT 1 FROM data_center.reference WHERE generation=p.id)`).Error
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
}

// Run refreshes the shared read model until the service shuts down.
func Run(ctx context.Context, db *gorm.DB, log *zap.Logger) {
	timer := time.NewTicker(time.Minute)
	defer timer.Stop()
	for {
		if err := Publish(ctx, db); err != nil && ctx.Err() == nil {
			log.Warn("data center publication failed", zap.Error(err))
		}
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
	}
}
