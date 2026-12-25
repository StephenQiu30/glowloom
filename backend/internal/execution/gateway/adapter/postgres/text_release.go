package postgres

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

type releasePrice struct {
	price   domain.Price
	version int64
	until   time.Time
}

// Context tiers are immutable copies of the approved catalogue rates.
type textRateRows struct {
	TextTiers                                             []byte
	Input, Cached, Output, OffInput, OffCached, OffOutput string
}

func (r textRateRows) tariff(tier string) (*domain.TextTariff, error) {
	rates := domain.TextRates{Input: r.Input, CacheRead: r.Cached, CacheWrite: "0", Output: r.Output}
	t := &domain.TextTariff{Tiers: []domain.TextTier{{TextRates: rates}}}
	switch tier {
	case catalog.DeepSeekCNThrough2027:
		t.Schedule = tier
		t.OffPeak = &domain.TextRates{Input: r.OffInput, CacheRead: r.OffCached, CacheWrite: "0", Output: r.OffOutput}
	case "standard_context":
		if json.Unmarshal(r.TextTiers, &t.Tiers) != nil || len(t.Tiers) != 2 || t.Tiers[0].FromInput != 0 || t.Tiers[1].FromInput != 272001 {
			return nil, domain.ErrUnavailable
		}
	case "standard":
		if r.OffInput != "" || r.OffCached != "" || r.OffOutput != "" {
			return nil, domain.ErrUnavailable
		}
	default:
		return nil, domain.ErrUnavailable
	}
	return t, nil
}

func readTextPrices(tx *gorm.DB, driver string, revision, sale, purchase uuid.UUID, until time.Time) (releasePrice, releasePrice, error) {
	var rows []struct {
		ID                                              uuid.UUID
		ValidUntil                                      time.Time
		VersionNo                                       int64
		Currency, FX, Multiplier, Discount, ServiceTier string
		Rates                                           textRateRows `gorm:"embedded"`
	}
	q := tx.Table("ai.tariff_version AS t").
		Select(`t.id,t.version_no,t.valid_until,t.currency,t.fx::text,t.multiplier::text,t.discount::text,
 ref.service_tier,ref.text_tiers,i.rate::text AS input,h.rate::text AS cached,o.rate::text AS output,
 oi.rate::text AS off_input,oh.rate::text AS off_cached,oo.rate::text AS off_output`).
		Joins("JOIN catalog.reference_tariff ref ON ref.id=t.reference_id").
		Joins("JOIN ai.tariff_item i ON i.tariff_version_id=t.id AND i.metric='input'").
		Joins("JOIN ai.tariff_item h ON h.tariff_version_id=t.id AND h.metric='cached_input'").
		Joins("JOIN ai.tariff_item o ON o.tariff_version_id=t.id AND o.metric='output'").
		Joins("LEFT JOIN ai.tariff_item oi ON oi.tariff_version_id=t.id AND oi.metric='off_peak.input'").
		Joins("LEFT JOIN ai.tariff_item oh ON oh.tariff_version_id=t.id AND oh.metric='off_peak.cached_input'").
		Joins("LEFT JOIN ai.tariff_item oo ON oo.tariff_version_id=t.id AND oo.metric='off_peak.output'").
		Where(`t.id IN (?,?) AND ref.upstream_revision_id=?
 AND (ref.service_tier<>'standard_context' OR (t.currency='USD' AND NOT EXISTS (
  SELECT FROM (SELECT metric,rate,unit_quantity FROM catalog.reference_item WHERE reference_id=ref.id) expected
  FULL JOIN (SELECT metric,rate,unit_quantity FROM ai.tariff_item WHERE tariff_version_id=t.id) actual USING(metric)
  WHERE expected.rate IS DISTINCT FROM actual.rate OR expected.unit_quantity IS DISTINCT FROM actual.unit_quantity)))
 AND (t.side='sale' OR t.currency=ref.currency)
 AND t.valid_from<=clock_timestamp() AND t.valid_until>?`, sale, purchase, revision, until).
		Scan(&rows)
	if q.Error != nil {
		return releasePrice{}, releasePrice{}, q.Error
	}
	if len(rows) != 2 {
		return releasePrice{}, releasePrice{}, domain.ErrUnavailable
	}
	prices := make(map[uuid.UUID]releasePrice, 2)
	for _, r := range rows {
		tariff, err := r.Rates.tariff(r.ServiceTier)
		if err != nil || (driver == domain.DeepSeekChatTextV1 || driver == domain.ArkDeepSeekText) != (r.ServiceTier == catalog.DeepSeekCNThrough2027) ||
			(driver == domain.DeepSeekChatTextV1 || driver == domain.ArkDeepSeekText) && r.Currency != "CNY" {
			return releasePrice{}, releasePrice{}, domain.ErrUnavailable
		}
		price := domain.Price{Currency: r.Currency, FX: r.FX, Multiplier: r.Multiplier, Discount: r.Discount,
			TextTariff: tariff}
		if price.Validate() != nil {
			return releasePrice{}, releasePrice{}, domain.ErrUnavailable
		}
		prices[r.ID] = releasePrice{price: price, version: r.VersionNo, until: r.ValidUntil}
	}
	return prices[sale], prices[purchase], nil
}
