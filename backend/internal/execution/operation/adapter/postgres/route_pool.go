package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

type deliveryRoute struct{ ReleaseID, ModelID, ProviderID, ConfigVersionID, ProcurementPriceID uuid.UUID }

// selectPoolMember runs inside the send-claim transaction. Freeze the actual
// purchase identity before the first byte can leave; normal recovery reads it.
func (s *Store) selectPoolMember(tx *gorm.DB, id application.ProviderDispatchIdentity) (*deliveryRoute, error) {
	var pool struct {
		VersionID uuid.UUID
		Mode      string
	}
	r := tx.Table("operation.route_pool_binding AS b").
		Select("b.version_id, o.mode").
		Joins("JOIN operation.operation AS o ON o.id = b.operation_id").
		Where("b.operation_id = ?", id.OperationID).
		Scan(&pool)
	if r.Error != nil || r.RowsAffected == 0 {
		return nil, r.Error
	}
	var rows []deliveryRoute
	// Lock all candidate connections in UUID order to serialize capacity checks
	// even when another pool orders the same two connections differently.
	var lockedProviders []uuid.UUID
	memberProviders := tx.Table("catalog.route_pool_member AS member").
		Select("m.provider_id").
		Joins("JOIN catalog.model_release AS r ON r.id = member.release_id").
		Joins("JOIN catalog.model_profile AS m ON m.id = r.model_id").
		Where("member.version_id = ?", pool.VersionID)
	if err := tx.Table("catalog.provider AS p").
		Select("p.id").
		Where("p.id IN (?)", memberProviders).
		Order("p.id").
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&lockedProviders).Error; err != nil {
		return nil, err
	}
	r = tx.Table("catalog.route_pool_ready").
		Select("release_id, model_id, provider_id, config_version_id, procurement_price_id").
		Where("version_id = ? AND mode = ?", pool.VersionID, pool.Mode).
		Order("priority").
		Scan(&rows)
	if r.Error != nil {
		return nil, r.Error
	}
	for _, route := range rows {
		var limits struct{ ConcurrencyLimit, RateLimitPerMin int64 }
		if err := tx.Table("catalog.effective_provider_limit").
			Select("concurrency_limit, rate_limit_per_min").
			Where("id = ?", route.ProviderID).
			Scan(&limits).Error; err != nil {
			return nil, err
		}
		available, err := modelHasCapacity(tx, route.ProviderID, route.ReleaseID, id.OperationID, limits.ConcurrencyLimit, limits.RateLimitPerMin)
		if err != nil {
			return nil, err
		}
		if !available {
			continue
		}
		if err := tx.Table("operation.route_delivery").Create(map[string]any{
			"operation_id":         id.OperationID,
			"release_id":           route.ReleaseID,
			"procurement_price_id": route.ProcurementPriceID,
		}).Error; err != nil {
			return nil, err
		}
		return &route, nil
	}
	if len(rows) > 0 {
		return nil, application.ErrManagedCapacity
	}
	return nil, application.ErrWorkflowModelUnavailable
}

// ClaimUnsentBackup reserves the only permitted replacement after the worker
// observed a failed dial. Replays and post-send timeouts cannot acquire it.
func (s *Store) ClaimUnsentBackup(ctx context.Context, id application.ProviderDispatchIdentity, failedKey uuid.UUID) (bool, error) {
	claimed := false
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireWorker(tx, id.OperationID, true); err != nil {
			return err
		}
		var pool struct {
			VersionID, ReleaseID uuid.UUID
			Mode                 string
		}
		r := tx.Table("operation.operation AS o").
			Select("b.version_id, d.release_id, o.mode").
			Joins("JOIN operation.route_pool_binding AS b ON b.operation_id = o.id").
			Joins("JOIN operation.route_delivery AS d ON d.operation_id = o.id").
			Joins("JOIN operation.provider_credential_binding AS k ON k.operation_id = o.id AND k.credential_id = ?", failedKey).
			Joins("JOIN operation.provider_call AS c ON c.operation_id = o.id AND c.action = 'submit' AND c.attempt = 1 AND c.dispatch_started_at IS NOT NULL AND c.receipt IS NULL AND NOT c.is_delete").
			Where("o.id = ? AND o.project_id = ? AND o.provider_request_key = ? AND o.status = 'submitting' AND NOT o.is_delete", id.OperationID, id.ProjectID, id.RequestKey).
			Where("NOT EXISTS (SELECT 1 FROM operation.operation_event WHERE operation_id = o.id AND reason = 'user_cancel_requested' AND NOT is_delete)").
			Where("NOT EXISTS (SELECT 1 FROM operation.route_retry WHERE operation_id = o.id)").
			Where("NOT EXISTS (SELECT 1 FROM operation.provider_result WHERE operation_id = o.id)").
			Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "o"}}).
			Scan(&pool)
		if r.Error != nil || r.RowsAffected != 1 {
			return r.Error
		}
		if err := s.checkStoredBillingBarrier(tx, id.ProjectID, id.OperationID); err != nil {
			return err
		}
		if err := s.checkWorkflowInputsForSubmission(tx, id.OperationID, id.ProjectID); err != nil {
			return err
		}
		var lockedProviders []uuid.UUID
		readyProviders := tx.Table("catalog.route_pool_ready AS c").
			Select("c.provider_id").
			Where("version_id = ?", pool.VersionID)
		if err := tx.Table("catalog.provider AS p").
			Select("p.id").
			Where("p.id IN (?)", readyProviders).
			Order("p.id").
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&lockedProviders).Error; err != nil {
			return err
		}
		// A failed pre-connect dial applies to this connection, not its other
		// keys individually or unrelated connections sharing billing capacity.
		var failedCred struct{ ProviderID uuid.UUID }
		credRes := tx.Table("catalog.provider_credential").
			Select("provider_id").
			Where("id = ?", failedKey).
			Scan(&failedCred)
		if credRes.Error != nil {
			return credRes.Error
		}
		if credRes.RowsAffected == 1 {
			if err := tx.Table("catalog.route_connection_cooldown").
				Clauses(clause.OnConflict{
					Columns: []clause.Column{{Name: "provider_id"}},
					DoUpdates: clause.Assignments(map[string]any{
						"until_at": gorm.Expr("greatest(catalog.route_connection_cooldown.until_at, excluded.until_at)"),
					}),
				}).
				Create(map[string]any{
					"provider_id": failedCred.ProviderID,
					"until_at":    gorm.Expr("now() + interval '15 seconds'"),
				}).Error; err != nil {
				return err
			}
		}
		var rows []struct {
			ReleaseID, ProviderID, ProcurementPriceID uuid.UUID
			ConcurrencyLimit, RateLimitPerMin         int64
		}
		if err := tx.Table("catalog.route_pool_ready AS c").
			Select("c.release_id, c.provider_id, c.procurement_price_id, p.concurrency_limit, p.rate_limit_per_min").
			Joins("JOIN catalog.effective_provider_limit AS p ON p.id = c.provider_id").
			Where("version_id = ? AND mode = ? AND release_id <> ?", pool.VersionID, pool.Mode, pool.ReleaseID).
			Order("priority").
			Scan(&rows).Error; err != nil {
			return err
		}
		for _, route := range rows {
			available, err := modelHasCapacity(tx, route.ProviderID, route.ReleaseID, id.OperationID, route.ConcurrencyLimit, route.RateLimitPerMin)
			if err != nil {
				return err
			}
			if !available {
				continue
			}
			var candidate struct{ ID uuid.UUID }
			candRes := tx.Table("catalog.verified_route_key AS v").
				Select("k.id").
				Joins("JOIN catalog.provider_credential AS k ON k.id = v.credential_id").
				Joins("JOIN catalog.model_release AS r ON r.id = v.release_id").
				Joins("JOIN catalog.model_profile AS m ON m.id = r.model_id").
				Joins("JOIN catalog.provider_config_version AS cfg ON cfg.id = r.config_version_id").
				Joins("JOIN catalog.provider_preset_version AS pv ON pv.id = cfg.preset_version_id").
				Joins("JOIN catalog.provider_preset AS preset ON preset.id = pv.preset_id").
				Where("r.id = ? AND v.mode = ? AND NOT preset.emergency_disabled AND NOT preset.archived AND m.active_release_id = r.id AND m.status = 'active' AND r.status = 'active'", route.ReleaseID, pool.Mode).
				Where("(k.status = 'active' OR (k.status = 'draining' AND k.pool_enabled)) AND NOT k.is_delete").
				Order("k.id").
				Limit(1).
				Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "k, m, r, preset", Raw: true}}).
				Scan(&candidate)
			if candRes.Error != nil {
				return candRes.Error
			}
			if candRes.RowsAffected == 0 {
				continue
			}
			r := tx.Table("operation.route_retry").
				Clauses(clause.OnConflict{DoNothing: true}).
				Create(map[string]any{
					"operation_id":         id.OperationID,
					"release_id":           route.ReleaseID,
					"credential_id":        candidate.ID,
					"procurement_price_id": route.ProcurementPriceID,
					"reason":               application.DialNotSent,
				})
			if r.Error != nil {
				return r.Error
			}
			if r.RowsAffected == 1 {
				claimed = true
				return nil
			}
		}
		return nil
	})
	return claimed, err
}
