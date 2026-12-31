package postgres

import (
	"encoding/json"
	"reflect"
	"strings"

	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// modelPresets reads only published catalogue defaults for the onboarding form.
// The projection deliberately excludes credentials and account-specific pricing.
func modelPresets(tx *gorm.DB) ([]json.RawMessage, error) {
	return modelPresetDocuments(tx, "")
}

func modelPresetDocuments(tx *gorm.DB, key string) ([]json.RawMessage, error) {
	return readModelPresetDocuments(tx, key, false)
}

func readModelPresetDocuments(tx *gorm.DB, key string, forAccount bool) ([]json.RawMessage, error) {
	var rows []struct{ Document []byte }
	err := tx.Table("catalog.provider_preset AS p").
		Select(`jsonb_build_object(
 'key',v.id::text || '/' || m.model_key, 'provider',v.payload->>'name',
 'adapter',m.payload->>'adapter_key','base_url',v.payload->'config'->>'base_url',
 'name',m.payload->>'display_name','upstream',m.payload->>'provider_model_id',
 'logical_name',eq.logical_name, 'onboarding_name',CASE
  WHEN eq.logical_name IS NOT NULL THEN eq.logical_name
  WHEN count(*) OVER (PARTITION BY m.payload->>'display_name', m.payload->>'capability'='text.generate')=1
   THEN m.payload->>'display_name'
  WHEN count(*) OVER (PARTITION BY m.payload->>'display_name',m.payload->>'capability'='text.generate',v.payload->>'name')=1
   THEN concat(m.payload->>'display_name',' · ',v.payload->>'name')
  ELSE concat(m.payload->>'display_name',' · ',v.payload->>'name',' · ',m.payload->>'provider_model_id')
 END,
 'capability',m.payload->>'capability','modes',m.payload->'modes',
 'fields',COALESCE(m.payload->'execution'->'param_schema','[]'::jsonb),
 'concurrency',v.payload->'config'->'concurrency_limit','rpm',v.payload->'config'->'rate_limit_per_min',
 'rates',COALESCE(price.reference_lines,'[]'::jsonb),'official_price',price.official_price,
 'official_price_observed_on',price.official_price_observed_on,'official_price_source_url',price.source_url,
 'currency',tariff.currency,'price_unit',tariff.unit,
 'price_fx',CASE WHEN tariff.currency='CNY' THEN '1' ELSE COALESCE(reviewed.fx,trim_scale(conversion.rate_to_cny)::text) END,
 'price_fx_observed_on',CASE WHEN reviewed.fx IS NULL THEN conversion.observed_on END,
 'price_fx_source_url',CASE WHEN reviewed.fx IS NULL THEN conversion.source_url END,
 'video_estimate',price.video_estimate,
 'price_source_url',tariff.source_url,'price_revision',reviewed.id,'price_observed_on',COALESCE(reviewed.observed_on,price.official_price_observed_on),
 'price_current',tariff.current,'quick_onboarding', CASE WHEN p.origin='builtin' AND price.quick_onboarding IS NOT NULL AND price.video_estimate IS NOT NULL
 AND m.payload->'modes' @> '["text2video"]'::jsonb THEN
 jsonb_strip_nulls(jsonb_build_object('resolution',price.quick_onboarding->>'resolution')) END,'request_micros',CASE WHEN tariff.unit IN ('per_image','per_request') AND tariff.current
 AND (tariff.rule - ARRAY['base_micros','pricing_strategy'])='{}'::jsonb
 AND COALESCE(tariff.rule->>'pricing_strategy','') IN ('','image_flat_v1')
 THEN tariff.rule->'base_micros' END,
 'media_tariff',CASE WHEN m.payload->>'capability' IN ('audio.generate','image.generate','video.generate') AND tariff.current
 AND (reviewed.unit IS NULL OR reviewed.rule=price.rule AND reviewed.currency::text=price.currency)
 AND price.gateway_media_tariff IS NOT NULL THEN price.gateway_media_tariff || jsonb_build_object(
   'source_url',price.source_url,'observed_on',price.official_price_observed_on
 ) END,
 'text_tariff',CASE WHEN m.payload->>'capability'='text.generate' AND tariff.current
 AND (reviewed.unit IS NULL OR reviewed.rule=price.rule AND reviewed.currency::text=price.currency)
 AND price.gateway_text_tariff IS NOT NULL THEN price.gateway_text_tariff || jsonb_build_object(
   'source_url',price.source_url,'observed_on',price.official_price_observed_on
 ) END,
 'token_price',CASE WHEN m.payload->>'capability'='text.embed' AND tariff.unit='per_1k_tokens' AND tariff.current
 AND (tariff.rule - 'input_micros_per_1k')='{}'::jsonb AND jsonb_typeof(tariff.rule->'input_micros_per_1k')='number'
 THEN jsonb_build_object('input',(tariff.rule->>'input_micros_per_1k')::numeric * 1000,'output',0,'cache_read',0,'cache_write',0)
 WHEN m.payload->>'capability'='text.generate' AND tariff.unit='per_1k_tokens' AND tariff.current
 AND COALESCE(tariff.rule->>'pricing_strategy','') IN ('','token_io_v1')
 AND (tariff.rule - ARRAY['input_micros_per_1k','cached_input_micros_per_1k','output_micros_per_1k','pricing_strategy'])='{}'::jsonb
 AND jsonb_typeof(tariff.rule->'input_micros_per_1k')='number'
 AND jsonb_typeof(tariff.rule->'output_micros_per_1k')='number'
 AND COALESCE(jsonb_typeof(tariff.rule->'cached_input_micros_per_1k'),'number')='number'
 THEN jsonb_strip_nulls(jsonb_build_object(
   'input',(tariff.rule->>'input_micros_per_1k')::numeric * 1000,
   'cache_read',COALESCE(tariff.rule->>'cached_input_micros_per_1k',tariff.rule->>'input_micros_per_1k')::numeric * 1000,
   'cache_write',CASE WHEN reviewed.unit IS NULL AND price.adapter_key = 'openrouter'
     AND (price.official_price->>'input_cache_write') ~ '^[0-9]+([.][0-9]+){0,1}$'
     THEN trim_scale((price.official_price->>'input_cache_write')::numeric * 1000000000000) END,
   'output',(tariff.rule->>'output_micros_per_1k')::numeric * 1000
 )) END) || CASE WHEN ? THEN jsonb_build_object('account_driver',v.payload->'config','account_video_defaults',price.quick_onboarding)
 ELSE '{}'::jsonb END AS document`, forAccount).
		Joins(`JOIN LATERAL (SELECT id,payload FROM catalog.provider_preset_version WHERE preset_id=p.id
 ORDER BY version_no DESC LIMIT 1) v ON true`).
		Joins(`JOIN LATERAL (
   SELECT model_key,ordinal,payload FROM catalog.model_preset WHERE preset_version_id=v.id
   UNION ALL
   -- Project the installed retrieval protocol without changing frozen generation catalogues.
   SELECT ep.provider_model_id,NULL::integer,jsonb_build_object(
     'adapter_key',ep.adapter_key,'display_name',ep.official_price->>'display_name','provider_model_id',ep.provider_model_id,
     'capability',?::text,'modes','[]'::jsonb,'lifecycle','active','requires_model_selection',false)
   FROM catalog.model_price_preset ep WHERE p.origin='builtin' AND p.slug='volcengine-ark'
   AND v.payload->'config'->>'base_url'=? AND ep.adapter_key=v.payload->'config'->>'adapter_key' AND ep.provider_model_id=?
 ) m ON true`, domain.EmbeddingCapability, domain.EmbeddingBaseURL, domain.EmbeddingModel).
		Joins("LEFT JOIN catalog.model_equivalence eq ON eq.preset_version_id=v.id AND eq.model_key=m.model_key").
		Joins(`LEFT JOIN catalog.starter_model starter ON starter.adapter_key=m.payload->>'adapter_key'
 AND starter.provider_model_id=m.payload->>'provider_model_id' AND p.origin='builtin'`).
		Joins(`LEFT JOIN catalog.model_price_preset price ON price.adapter_key=m.payload->>'adapter_key'
 AND price.provider_model_id=m.payload->>'provider_model_id'`).
		Joins(`LEFT JOIN LATERAL (
  SELECT proc.unit,proc.rule,proc.currency,proc.source_url,proc.id,proc.fx_rate_to_cny::text AS fx,
         (snapshot.source_fetched_at AT TIME ZONE 'UTC')::date AS observed_on
  FROM catalog.model_price_candidate snapshot
  JOIN catalog.price_rule_version published ON published.id=snapshot.published_price_version_id
  JOIN catalog.price_rule_version proc ON proc.model_profile_id=published.model_profile_id
   AND proc.id::text=COALESCE(published.rule->>'procurement_price_version_id',published.id::text)
  WHERE snapshot.adapter_key=m.payload->>'adapter_key'
  AND snapshot.provider_model_id=m.payload->>'provider_model_id' AND snapshot.status='published'
  AND NOT published.is_delete AND published.effective_from<=now() AND published.reviewed_at<=now()
  AND NOT proc.is_delete AND proc.effective_from<=now() AND proc.reviewed_at<=now()
  AND proc.currency IN ('CNY','USD') AND proc.source_url IS NOT NULL
  ORDER BY proc.effective_from DESC,proc.reviewed_at DESC,proc.id LIMIT 1
 ) reviewed ON true`).
		Joins(`CROSS JOIN LATERAL (SELECT
  COALESCE(reviewed.unit,price.unit) AS unit,COALESCE(reviewed.rule,price.rule) AS rule,
  COALESCE(reviewed.currency::text,price.currency) AS currency,
  COALESCE(reviewed.source_url,price.source_url) AS source_url,
  (reviewed.unit IS NOT NULL OR price.executable_until IS NULL OR price.executable_until > (now() AT TIME ZONE 'Asia/Shanghai')::date) AS current
 ) tariff`).
		Joins(`LEFT JOIN LATERAL (
  SELECT rate_to_cny,observed_on,source_url
  FROM catalog.currency_conversion_reference
  WHERE currency=tariff.currency AND observed_on<=CURRENT_DATE
  ORDER BY observed_on DESC LIMIT 1
 ) conversion ON true`).
		Where(`NOT p.archived AND NOT p.emergency_disabled
 AND m.payload->>'adapter_key'=v.payload->'config'->>'adapter_key'
 AND m.payload->>'lifecycle' IN ('active','alias')
 AND m.payload->>'provider_model_id'<>''
 AND m.payload->>'requires_model_selection'='false'
 AND (m.payload->>'capability'<>'audio.generate' OR m.payload->>'adapter_key' IN ('volcengine_speech','volcengine_ark'))
 AND (?='' OR v.id::text || '/' || m.model_key=?)`, key, key).
		Order("starter.ordinal NULLS LAST,p.slug,m.ordinal,m.model_key").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	out := make([]json.RawMessage, 0, len(rows))
	for _, row := range rows {
		document := json.RawMessage(row.Document)
		if key == "" && !forAccount {
			var err error
			document, err = addPriceSnapshots(document)
			if err != nil {
				return nil, err
			}
		}
		out = append(out, document)
	}
	return out, nil
}

// validatePresetTariff prevents a public tariff from being submitted for a
// different upstream ID, URL or currency. Explicit custom contracts use no preset.
func validatePresetTariff(tx *gorm.DB, key string, price domain.Price, route *domain.Route) error {
	if key == "" || price.TextTariff == nil && price.MediaTariff == nil {
		return nil
	}
	rows, err := modelPresets(tx)
	if err != nil {
		return err
	}
	for _, raw := range rows {
		var preset struct {
			Key         string              `json:"key"`
			Currency    string              `json:"currency"`
			BaseURL     string              `json:"base_url"`
			Upstream    string              `json:"upstream"`
			TextTariff  *domain.TextTariff  `json:"text_tariff"`
			MediaTariff *domain.MediaTariff `json:"media_tariff"`
		}
		if err := json.Unmarshal(raw, &preset); err != nil {
			return err
		}
		if preset.Key != key {
			continue
		}
		if preset.Currency != price.Currency || !reflect.DeepEqual(preset.TextTariff, price.TextTariff) ||
			!reflect.DeepEqual(preset.MediaTariff, price.MediaTariff) ||
			route != nil && (route.UpstreamModel != preset.Upstream || strings.TrimRight(route.BaseURL, "/") != strings.TrimRight(preset.BaseURL, "/")) {
			return domain.ErrInvalid
		}
		return nil
	}
	return domain.ErrInvalid
}
