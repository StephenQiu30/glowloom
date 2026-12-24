package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// modelHasCapacity runs with the provider row locked. Seedream's native
// quota counts requested images in a rolling minute across account keys.
func modelHasCapacity(tx *gorm.DB, provider, release, operation uuid.UUID, concurrency, rpm int64) (bool, error) {
	var model struct {
		ID, Group       string
		Images          int64
		ImagesPerMinute int64
	}
	r := tx.Table("catalog.provider p").
		Select(`v.provider_model_id AS id, coalesce(nullif(p.quota_group,''), p.id::text) AS "group", o.output_count AS images, coalesce(l.images_per_minute, 0) AS images_per_minute`).
		Joins("JOIN catalog.model_release r ON r.id = ?", release).
		Joins("JOIN catalog.model_profile_version v ON v.id = r.model_version_id").
		Joins("JOIN operation.operation o ON o.id = ?", operation).
		Joins("LEFT JOIN catalog.model_image_limit l ON l.adapter_key = p.adapter_key AND l.provider_model_id = v.provider_model_id").
		Where("p.id = ?", provider).
		Scan(&model)
	if r.Error != nil || r.RowsAffected != 1 {
		return false, r.Error
	}
	if model.ImagesPerMinute == 0 {
		u, err := readProviderUsage(tx, provider)
		return err == nil && u.Active < concurrency && u.Recent < rpm, err
	}
	if err := advisoryLockByHash(tx, "image-quota/"+model.Group+"/"+model.ID); err != nil {
		return false, err
	}
	peers := tx.Table("catalog.provider peer").
		Select("peer.id").
		Joins("JOIN catalog.provider own ON own.id = ?", provider).
		Where("peer.adapter_key = own.adapter_key AND (peer.id = own.id OR (own.quota_group <> '' AND peer.quota_group = own.quota_group))")
	submitSends := tx.Table("operation.provider_call c").
		Select("c.operation_id, c.dispatch_started_at AS sent, coalesce(d.release_id, b.release_id) AS release_id, k.provider_id").
		Joins("JOIN operation.provider_binding b ON b.operation_id = c.operation_id").
		Joins("JOIN operation.provider_credential_binding cb ON cb.operation_id = c.operation_id").
		Joins("JOIN catalog.provider_credential k ON k.id = cb.credential_id").
		Joins("LEFT JOIN operation.route_delivery d ON d.operation_id = c.operation_id").
		Where("c.dispatch_started_at > clock_timestamp() - interval '1 minute' AND c.action = 'submit' AND NOT c.is_delete").
		Where("NOT EXISTS (SELECT 1 FROM operation.route_retry retry WHERE retry.operation_id = c.operation_id)")
	retrySends := tx.Table("operation.route_retry retry").
		Select("retry.operation_id, retry.created_at AS sent, retry.release_id, k.provider_id").
		Joins("JOIN catalog.provider_credential k ON k.id = retry.credential_id").
		Where("retry.created_at > clock_timestamp() - interval '1 minute'")
	var used int64
	err := tx.Table("((?) UNION ALL (?)) AS sends", submitSends, retrySends).
		Select("coalesce(sum(o.output_count), 0)").
		Joins("JOIN (?) AS peers ON peers.id = sends.provider_id", peers).
		Joins("JOIN operation.operation o ON o.id = sends.operation_id").
		Joins("JOIN catalog.model_release r ON r.id = sends.release_id").
		Joins("JOIN catalog.model_profile_version v ON v.id = r.model_version_id").
		Where("v.provider_model_id = ?", model.ID).
		Scan(&used).Error
	return err == nil && used+model.Images <= model.ImagesPerMinute, err
}
