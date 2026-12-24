package postgres

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// readMediaContract reuses the reviewed preset compiler. It reads only the
// frozen preset version and tariff, never the latest provider picker.
func readMediaContract(tx *gorm.DB, revision uuid.UUID, release *domain.ModelRelease, mode string, approved []byte, route domain.Route, until time.Time) (domain.Model, json.RawMessage, releasePrice, releasePrice, error) {
	m, driver, reference, err := compileMedia(tx, revision, mode, approved, route)
	if err != nil {
		return domain.Model{}, nil, releasePrice{}, releasePrice{}, err
	}
	sale, purchase, err := readMediaPrices(tx, reference, release, m.Price, until)
	return m, driver, sale, purchase, err
}

func compileMedia(tx *gorm.DB, revision uuid.UUID, mode string, approved []byte, route domain.Route) (domain.Model, json.RawMessage, uuid.UUID, error) {
	var empty domain.Model
	var row struct {
		ReferenceID uuid.UUID
		Document    platformdb.JSONB
	}
	q := tx.Table("catalog.media_profile AS f").
		Select(`f.reference_id,jsonb_build_object(
    'key',v.id::text||'/'||m.model_key,'onboarding_name',m.payload->>'display_name',
    'adapter',m.payload->>'adapter_key','upstream',m.payload->>'provider_model_id',
    'base_url',v.payload->'config'->>'base_url','account_driver',v.payload->'config',
    'capability',m.payload->>'capability','modes',m.payload->'modes',
    'fields',m.payload->'execution'->'param_schema','account_video_defaults',f.video_defaults,
    'quick_onboarding',f.video_defaults,'video_estimate',f.video_estimate,'media_tariff',f.image_tariff,
    'price_current',true,'price_fx','1','currency',t.currency,
    'price_source_url',e.url,'price_observed_on',e.observed_at) AS document`).
		Joins("JOIN catalog.provider_preset_version v ON v.id=f.preset_version_id").
		Joins("JOIN catalog.model_preset m ON m.preset_version_id=v.id AND m.model_key=f.model_key").
		Joins("JOIN catalog.reference_tariff t ON t.id=f.reference_id AND t.service_tier='media'").
		Joins("JOIN catalog.source_evidence e ON e.id=t.source_id AND e.kind='tariff'").
		Joins("JOIN catalog.source_evidence params ON params.id=f.parameter_source_id AND params.kind='parameters'").
		Where(`f.upstream_revision_id=? AND m.payload->>'lifecycle'='active'
 AND m.payload->>'adapter_key' IN ('volcengine_ark','openai') AND m.payload->>'capability'=? AND m.payload->>'provider_model_id'=?
 AND v.payload->'config'->>'base_url'=?`, revision, mode+".generate", route.UpstreamModel, route.BaseURL).
		Scan(&row)
	if q.Error != nil {
		return empty, nil, uuid.Nil, q.Error
	}
	var preset accountPreset
	var modes []string
	if q.RowsAffected != 1 || json.Unmarshal(row.Document, &preset) != nil || json.Unmarshal(approved, &modes) != nil || len(modes) == 0 {
		return empty, nil, uuid.Nil, domain.ErrUnavailable
	}
	resolution := ""
	if preset.VideoDefaults != nil {
		resolution = preset.VideoDefaults.Resolution
	}
	base, err := preset.price(resolution)
	if err != nil {
		return empty, nil, uuid.Nil, err
	}
	// The release itself identifies the immutable source and both versions.
	base.Source = nil
	driver := preset.probeRoute()
	m, err := preset.initialModel(driver, base)
	if err != nil {
		return empty, nil, uuid.Nil, domain.ErrUnavailable
	}
	for i, mode := range modes {
		if !slices.Contains(m.Modes, mode) || slices.Contains(modes[:i], mode) {
			return empty, nil, uuid.Nil, domain.ErrUnavailable
		}
	}
	m.Modes = modes
	return m, driver.DriverConfig, row.ReferenceID, nil
}

// An approval must cover every band exactly once with the right denominator.
// Commercial discounts and markup are attached to the version, not its units.
func readMediaPrices(tx *gorm.DB, reference uuid.UUID, r *domain.ModelRelease, base domain.Price, until time.Time) (releasePrice, releasePrice, error) {
	var rows []struct {
		ID                       uuid.UUID
		ValidUntil               time.Time
		VersionNo                int64
		Multiplier, Discount, FX string
	}
	q := tx.Table("ai.tariff_version AS t").
		Select("t.id,t.version_no,t.valid_until,t.fx::text AS fx,t.multiplier::text,t.discount::text").
		Where(`t.id IN (?,?) AND t.reference_id=? AND t.currency=? AND (t.currency='USD' OR t.fx=1)
 AND t.valid_from<=clock_timestamp() AND t.valid_until>?
 AND EXISTS(SELECT 1 FROM ai.tariff_item WHERE tariff_version_id=t.id)
 AND NOT EXISTS (
    SELECT 1 FROM (SELECT metric,rate,unit_quantity FROM catalog.reference_item WHERE reference_id=?) expected
    FULL JOIN (SELECT metric,rate,unit_quantity FROM ai.tariff_item WHERE tariff_version_id=t.id) actual USING(metric)
    WHERE expected.rate IS DISTINCT FROM actual.rate OR expected.unit_quantity IS DISTINCT FROM actual.unit_quantity)`,
			r.SaleVersionID, r.PurchaseVersionID, reference, base.Currency, until, reference).
		Scan(&rows)
	if q.Error != nil {
		return releasePrice{}, releasePrice{}, q.Error
	}
	if len(rows) != 2 {
		return releasePrice{}, releasePrice{}, domain.ErrUnavailable
	}
	prices := make(map[uuid.UUID]releasePrice, 2)
	for _, row := range rows {
		price := base
		price.FX = row.FX
		price.Multiplier, price.Discount = row.Multiplier, row.Discount
		if price.Validate() != nil {
			return releasePrice{}, releasePrice{}, domain.ErrUnavailable
		}
		prices[row.ID] = releasePrice{price: price, version: row.VersionNo, until: row.ValidUntil}
	}
	return prices[r.SaleVersionID], prices[r.PurchaseVersionID], nil
}

// ReviewedMediaRates reads the same immutable billing items checked by
// readMediaPrices. Commercial terms are applied by the domain price model.
func ReviewedMediaRates(ctx context.Context, db *gorm.DB, m domain.Model, route domain.Route) ([]MediaRate, error) {
	if m.Release == nil || m.Protocol != "media" || m.ID != route.ModelID {
		return nil, domain.ErrInvalid
	}
	var items []MediaRate
	if err := db.WithContext(ctx).Table("ai.tariff_item AS s").
		Select("s.metric,s.rate::text AS sale,p.rate::text AS purchase").
		Joins("JOIN ai.tariff_item p USING(metric,unit_quantity)").
		Where("s.tariff_version_id=? AND p.tariff_version_id=?", m.Release.SaleVersionID, m.Release.PurchaseVersionID).
		Order("split_part(s.metric,'.',2), nullif(substring(s.metric from '[.]([1-9][0-9]*)$'),'')::bigint NULLS LAST, s.metric").
		Scan(&items).Error; err != nil {
		return nil, err
	}
	return projectMediaRates(m, route.Purchase, items)
}

func projectMediaRates(m domain.Model, purchase domain.Price, items []MediaRate) ([]MediaRate, error) {
	rates := make([]MediaRate, 0, len(items))
	for _, item := range items {
		if !m.PublishesMediaMetric(item.Metric) {
			continue
		}
		sale, err := m.Price.UnitCNY(item.Sale)
		if err != nil {
			return nil, err
		}
		cost, err := purchase.UnitCNY(item.Purchase)
		if err != nil {
			return nil, err
		}
		rates = append(rates, MediaRate{Original: item.Sale, Metric: item.Metric, Sale: sale, Purchase: cost})
	}
	if len(rates) == 0 {
		return nil, domain.ErrUnavailable
	}
	return rates, nil
}

// MediaRate pairs the sale and purchase rates for one approved meter.
type MediaRate struct {
	Original string `json:"-" gorm:"-"`
	Metric   string `json:"metric" binding:"required"`
	Sale     string `json:"sale" binding:"required"`
	Purchase string `json:"purchase" binding:"required"`
}
