package postgres

import (
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
)

// Only installed models with catalog provenance enter preset pricing review.
// Effective sales are resolved from the active release, not the latest edit.
func adminPresetPricingSubquery(tx *gorm.DB) *gorm.DB {
	latestSub := tx.Table("catalog.price_rule_version AS p").
		Select("p.id, p.unit").
		Where("p.model_profile_id = m.id AND NOT p.is_delete").
		Order("p.version_no DESC").
		Limit(1)
	purchaseSub := tx.Table("catalog.price_rule_version AS p").
		Select("p.id").
		Where("p.model_profile_id = m.id AND NOT p.is_delete AND p.source_url IS NOT NULL AND p.reviewed_at <= now() AND NOT jsonb_exists(p.rule, 'procurement_price_version_id') AND NOT jsonb_exists(p.rule, 'markup_multiplier') AND NOT jsonb_exists(p.rule, 'discount_factor')").
		Order("p.version_no DESC").
		Limit(1)
	saleSub := tx.Table("catalog.price_rule_version AS p").
		Select("p.id, p.unit").
		Joins("JOIN catalog.price_rule_version tariff ON tariff.id::text = p.rule->>'procurement_price_version_id' AND tariff.model_profile_id = m.id AND tariff.unit = p.unit AND NOT tariff.is_delete").
		Where("p.model_profile_id = m.id AND NOT p.is_delete AND p.source_url IS NOT NULL AND p.reviewed_at <= now() AND tariff.source_url IS NOT NULL AND tariff.reviewed_at <= now() AND tariff.effective_from <= p.effective_from AND jsonb_exists(p.rule, 'cached_input_micros_per_1k') = jsonb_exists(tariff.rule, 'cached_input_micros_per_1k') AND jsonb_exists(p.rule, 'reference_scope') = jsonb_exists(tariff.rule, 'reference_scope') AND NOT jsonb_exists(tariff.rule, 'markup_multiplier') AND NOT jsonb_exists(tariff.rule, 'discount_factor') AND NOT jsonb_exists(tariff.rule, 'procurement_price_version_id')").
		Order("(p.id = r.price_version_id AND p.effective_from <= now()) DESC NULLS LAST, p.version_no DESC").
		Limit(1)
	pricedSub := tx.Table("catalog.model_profile AS m").
		Select(`provider.adapter_key AS provider_adapter_key, provider.logo_asset_id AS provider_logo_asset_id, m.id, m.model_key, m.provider_id, m.capability, m.display_name, m.status, m.current_version_id, m.revision, m.create_time, m.update_time,
			EXISTS (SELECT 1 FROM catalog.model_release old WHERE old.model_id = m.id AND old.status IN ('active', 'retired')) AS has_publication,
			latest.id IS NOT NULL AS has_price,
			COALESCE(active_price.unit, sale.unit, latest.unit, '') AS billing_unit,
			purchase.id IS NOT NULL AS procurement_ready,
			sale.id IS NOT NULL AS sale_ready,
			COALESCE(sale.id = active_price.id, false) AS sale_published,
			provider.status = 'active' AND EXISTS (SELECT 1 FROM catalog.provider_credential c WHERE c.provider_id = provider.id AND c.status = 'active' AND NOT c.is_delete) AS provider_ready`).
		Joins("JOIN catalog.provider provider ON provider.id = m.provider_id AND NOT provider.is_delete").
		Joins("LEFT JOIN catalog.model_release r ON r.id = m.active_release_id AND r.model_id = m.id AND r.status = 'active'").
		Joins("LEFT JOIN catalog.provider_config_version cfg ON cfg.id = r.config_version_id AND cfg.provider_id = provider.id").
		Joins("LEFT JOIN catalog.provider_preset_version pv ON pv.id = cfg.preset_version_id").
		Joins("LEFT JOIN catalog.provider_preset preset ON preset.id = pv.preset_id AND NOT preset.emergency_disabled").
		Joins("LEFT JOIN LATERAL (?) latest ON true", latestSub).
		Joins("LEFT JOIN LATERAL (?) purchase ON true", purchaseSub).
		Joins("LEFT JOIN LATERAL (?) sale ON true", saleSub).
		Joins("LEFT JOIN catalog.price_rule_version active_price ON active_price.id = r.price_version_id AND active_price.model_profile_id = m.id AND NOT active_price.is_delete AND active_price.effective_from <= now() AND jsonb_exists(active_price.rule, 'procurement_price_version_id') AND preset.id IS NOT NULL").
		Where("NOT m.is_delete AND provider.adapter_key IN ? AND (m.model_key = 'preset-' || m.id::text OR (m.candidate_snapshot->>'catalog_version' IS NOT NULL AND COALESCE(m.candidate_snapshot->'model'->>'source_url', '') NOT LIKE 'custom://%'))", domain.ManagedCloudAdapters())
	return tx.Table("(?) AS priced", pricedSub).
		Select(`priced.*, CASE
			WHEN status = 'archived' THEN 'inactive'
			WHEN sale_published AND status = 'active' AND provider_ready THEN 'billable'
			WHEN sale_published OR (has_publication AND status = 'disabled') THEN 'inactive'
			WHEN NOT sale_ready THEN 'price_pending'
			ELSE 'usage_pending'
		END AS billing_status`)
}
