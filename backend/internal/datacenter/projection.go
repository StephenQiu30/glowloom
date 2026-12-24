// Package datacenter serves versioned administrative business analytics.
package datacenter

import (
	"context"
	"database/sql"
	"time"

	"go.uber.org/zap"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type publicationRow struct {
	ID            int64     `gorm:"column:id;primaryKey;->"`
	AsOf          time.Time `gorm:"column:as_of"`
	MetricVersion string    `gorm:"column:metric_version"`
}

func (publicationRow) TableName() string { return "data_center.publication" }

// tryLockPublication acquires a PostgreSQL transaction-scoped advisory lock;
// GORM query builders have no typed primitive for pg_try_advisory_xact_lock.
func tryLockPublication(tx *gorm.DB) (bool, time.Time, error) {
	var acquired bool
	var asOf time.Time
	err := tx.Raw("SELECT pg_try_advisory_xact_lock(724901883), transaction_timestamp()").Row().Scan(&acquired, &asOf)
	return acquired, asOf, err
}

// applyFactSnapshot executes PostgreSQL's MATERIALIZED CTE + data-modifying
// UPDATE ... RETURNING + INSERT ... SELECT with ROW(...) IS NOT DISTINCT FROM,
// which GORM query builders cannot express.
func applyFactSnapshot(tx *gorm.DB, gen int64) error {
	return tx.Exec(`WITH incoming AS MATERIALIZED (SELECT * FROM data_center.source_fact),
    closed AS (UPDATE data_center.fact f SET until=? WHERE until IS NULL AND NOT EXISTS
    (SELECT 1 FROM incoming i WHERE i.kind=f.kind AND i.key=f.key AND
     ROW(i.at,i.scope_id,i.project_id,i.actor_id,i.task_id,i.model_id,i.origin,i.modality,i.status,i.currency,i.amount,i.model_name,i.organization_id,i.space_type,i.artifact_key,i.actor_name,i.project_name,i.canvas_id,i.canvas_name,i.usage_kind)
     IS NOT DISTINCT FROM ROW(f.at,f.scope_id,f.project_id,f.actor_id,f.task_id,f.model_id,f.origin,f.modality,f.status,f.currency,f.amount,f.model_name,f.organization_id,f.space_type,f.artifact_key,f.actor_name,f.project_name,f.canvas_id,f.canvas_name,f.usage_kind))
    RETURNING kind,key)
    INSERT INTO data_center.fact(kind,key,at,scope_id,project_id,actor_id,task_id,model_id,origin,modality,status,currency,amount,model_name,organization_id,space_type,artifact_key,actor_name,project_name,canvas_id,canvas_name,usage_kind,since)
    SELECT i.*,? FROM incoming i LEFT JOIN closed c USING(kind,key)
    WHERE c.key IS NOT NULL OR NOT EXISTS(SELECT 1 FROM data_center.fact f WHERE f.kind=i.kind AND f.key=i.key AND f.until IS NULL)`, gen, gen).Error
}

// Publish serializes refreshes across replicas. One source snapshot closes superseded
// versions and opens replacements. A failed refresh leaves the last publication intact.
func Publish(ctx context.Context, db *gorm.DB) error {
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		acquired, asOf, err := tryLockPublication(tx)
		if err != nil || !acquired {
			return err
		}
		var recent int
		check := tx.Model(&publicationRow{}).
			Select("1").
			Where("as_of > clock_timestamp() - interval '1 minute' AND metric_version = ?", Version).
			Limit(1).
			Scan(&recent)
		if check.Error != nil || check.RowsAffected > 0 {
			return check.Error
		}
		pub := publicationRow{AsOf: asOf, MetricVersion: Version}
		if err := tx.Clauses(clause.Returning{Columns: []clause.Column{{Name: "id"}}}).Create(&pub).Error; err != nil {
			return err
		}
		if pub.ID == 0 {
			return nil
		}
		if err := applyFactSnapshot(tx, pub.ID); err != nil {
			return err
		}
		if err := tx.Where("expires_at < now()").Delete(&referenceRow{}).Error; err != nil {
			return err
		}
		minPub := tx.Model(&publicationRow{}).Select("min(id)").Where("as_of >= now() - interval '31 days'")
		if err := tx.Table("data_center.fact").Where("until <= (?)", minPub).Delete(nil).Error; err != nil {
			return err
		}
		return tx.Model(&publicationRow{}).
			Where("as_of < now() - interval '31 days'").
			Where("NOT EXISTS (SELECT 1 FROM data_center.fact WHERE since = data_center.publication.id)").
			Where("NOT EXISTS (SELECT 1 FROM data_center.fact WHERE until = data_center.publication.id)").
			Where("NOT EXISTS (SELECT 1 FROM data_center.reference WHERE generation = data_center.publication.id)").
			Delete(&publicationRow{}).Error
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
