package postgres

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

type releasePrice struct {
	price   domain.Price
	version int64
	until   time.Time
}

// Convert the three required flat-band rows into the existing exact-rational
// price engine. The driver has no cache-write meter; such usage is rejected.
func readTextPrices(tx *gorm.DB, revision, sale, purchase uuid.UUID, until time.Time) (releasePrice, releasePrice, error) {
	var rows []struct {
		ID                                                        uuid.UUID
		ValidUntil                                                time.Time
		VersionNo                                                 int64
		Currency, FX, Multiplier, Discount, Input, Cached, Output string
	}
	q := tx.Raw(`SELECT t.id,t.version_no,t.valid_until,t.currency,t.fx::text,t.multiplier::text,t.discount::text,
 i.rate::text AS input,h.rate::text AS cached,o.rate::text AS output
 FROM ai.tariff_version t JOIN catalog.reference_tariff ref ON ref.id=t.reference_id
 JOIN ai.tariff_item i ON i.tariff_version_id=t.id AND i.metric='input'
 JOIN ai.tariff_item h ON h.tariff_version_id=t.id AND h.metric='cached_input'
 JOIN ai.tariff_item o ON o.tariff_version_id=t.id AND o.metric='output'
 WHERE t.id IN (?,?) AND ref.upstream_revision_id=? AND ref.service_tier='standard'
 AND (t.side='sale' OR t.currency=ref.currency)
 AND t.valid_from<=clock_timestamp() AND t.valid_until>?`, sale, purchase, revision, until).Scan(&rows)
	if q.Error != nil {
		return releasePrice{}, releasePrice{}, q.Error
	}
	if len(rows) != 2 {
		return releasePrice{}, releasePrice{}, domain.ErrUnavailable
	}
	prices := make(map[uuid.UUID]releasePrice, 2)
	for _, r := range rows {
		rates := domain.TextRates{Input: r.Input, CacheRead: r.Cached, CacheWrite: "0", Output: r.Output}
		price := domain.Price{Currency: r.Currency, FX: r.FX, Multiplier: r.Multiplier, Discount: r.Discount,
			TextTariff: &domain.TextTariff{Tiers: []domain.TextTier{{TextRates: rates}}}}
		if price.Validate() != nil {
			return releasePrice{}, releasePrice{}, domain.ErrUnavailable
		}
		prices[r.ID] = releasePrice{price: price, version: r.VersionNo, until: r.ValidUntil}
	}
	return prices[sale], prices[purchase], nil
}
