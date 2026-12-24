package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

type providerUsage struct{ Active, Recent int64 }

// ProviderUsage shares dispatch accounting with explicit catalog checks. Callers
// hold the provider row lock so admission is serialized with managed generation.
func (s *Store) ProviderUsage(ctx context.Context, id uuid.UUID) (int64, int64, error) {
	usage, err := readProviderUsage(s.db.WithContext(ctx), id)
	return usage.Active, usage.Recent, err
}
func readProviderUsage(tx *gorm.DB, id uuid.UUID) (providerUsage, error) {
	// All connections with this administrator-defined account label share one
	// capacity budget. Callers hold the connection lock before the group lock.
	var membership struct{ QuotaGroup string }
	if err := tx.Table("catalog.provider").Select("quota_group").Where("id = ?", id).Scan(&membership).Error; err != nil {
		return providerUsage{}, err
	}
	ids := []uuid.UUID{id}
	if membership.QuotaGroup != "" {
		if err := advisoryLockByHash(tx, "provider-quota/"+membership.QuotaGroup); err != nil {
			return providerUsage{}, err
		}
		var peers []struct{ ID uuid.UUID }
		if err := tx.Table("catalog.provider").Select("id").Where("quota_group = ?", membership.QuotaGroup).Scan(&peers).Error; err != nil {
			return providerUsage{}, err
		}
		ids = ids[:0]
		for _, peer := range peers {
			ids = append(ids, peer.ID)
		}
	}
	// A synchronous endpoint that returned a classified request rejection has
	// stopped executing. Its unresolved charge still belongs to the original
	// operation; an ambiguous transport failure or asynchronous job keeps its slot.
	var counts providerUsage
	err := tx.Table("operation.provider_credential_binding cb").
		Select(`count(DISTINCT op.id) FILTER(WHERE op.status NOT IN ('completed','failed','cancelled','expired')
 AND NOT (op.status='manual' AND NOT v.supports_query AND op.capability IN ('image.generate','text.generate')
 AND call.provider_task_id IS NULL AND call.response_summary->>'state' IS NOT DISTINCT FROM 'unknown'
 AND COALESCE(call.response_summary->>'failure_code','') IN ('provider_invalid_parameters','provider_not_found','provider_input_content_rejected','provider_output_content_rejected','provider_request_rejected'))) AS active,
 count(DISTINCT op.id) FILTER(WHERE COALESCE(retry.created_at,call.dispatch_started_at)>now()-interval '1 minute') AS recent`).
		Joins("LEFT JOIN operation.route_retry retry ON retry.operation_id = cb.operation_id").
		Joins("JOIN catalog.provider_credential key ON key.id = COALESCE(retry.credential_id, cb.credential_id)").
		Joins("JOIN operation.operation op ON op.id = cb.operation_id").
		Joins("JOIN catalog.model_profile_version v ON v.id = op.model_profile_version_id").
		Joins("JOIN operation.provider_call call ON call.operation_id = op.id AND call.action = 'submit' AND call.dispatch_started_at IS NOT NULL AND NOT call.is_delete").
		Where("key.provider_id IN ?", ids).
		Scan(&counts).Error
	if err != nil {
		return counts, err
	}
	var voice, checks providerUsage
	if err := tx.Table("subject.voice_job").
		Select("count(*) FILTER(WHERE status IN ('dispatching','unknown')) AS active, count(*) FILTER(WHERE dispatch_started_at > now() - interval '1 minute') AS recent").
		Where("provider_id IN ?", ids).
		Scan(&voice).Error; err != nil {
		return counts, err
	}
	if err := tx.Table("catalog.provider_check").
		Select("count(*) FILTER(WHERE status IN ('pending','running') OR (kind='model_access' AND model_result IN ('unknown','accepted') AND tracking_ended_at IS NULL)) AS active, count(*) FILTER(WHERE dispatch_started_at > now() - interval '1 minute') AS recent").
		Where("provider_id IN ? AND kind <> ?", ids, "model_query").
		Scan(&checks).Error; err != nil {
		return counts, err
	}
	counts.Active += voice.Active + checks.Active
	counts.Recent += voice.Recent + checks.Recent
	return counts, nil
}
