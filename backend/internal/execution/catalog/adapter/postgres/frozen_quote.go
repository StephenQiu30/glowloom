package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
)

// LockManagedQuoteRelease locks the model and provider while matching the
// prepared model and price. It returns nil for models outside managed execution.
func (s *Store) LockManagedQuoteRelease(ctx context.Context, modelVersionID uuid.UUID, priceVersionID *uuid.UUID) (*application.ManagedQuoteRelease, error) {
	tx, err := s.requireModelReadTransaction(ctx)
	if err != nil {
		return nil, err
	}
	var row struct {
		AdapterKey string
		Endpoint   string
		ReleaseID  uuid.UUID
	}
	err = tx.Table("catalog.model_profile_version AS v").
		Select("provider.adapter_key, coalesce(v.limits->>'provider_endpoint', '') AS endpoint, published.id AS release_id").
		Joins("JOIN catalog.model_profile AS m ON m.id = v.model_profile_id").
		Joins("JOIN catalog.provider AS provider ON provider.id = m.provider_id").
		Joins(activeReleaseJoin+" AND published.model_version_id = v.id AND published.price_version_id = ?", priceVersionID).
		Where("v.id = ?", modelVersionID).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "m, provider", Raw: true}}).
		Scan(&row).Error
	if err != nil {
		return nil, err
	}
	if !domain.IsManagedCloud(row.AdapterKey) {
		return nil, nil
	}
	if row.ReleaseID == uuid.Nil {
		return nil, application.ErrModelSourceUnavailable
	}
	return &application.ManagedQuoteRelease{ID: row.ReleaseID, AllowsPool: row.Endpoint == ""}, nil
}

// QuotePoolVersion reads the latest pool after the caller has bound the release
// in the same transaction. Returns a zero UUID when no pool has been published.
func (s *Store) QuotePoolVersion(ctx context.Context, releaseID uuid.UUID) (uuid.UUID, error) {
	tx, err := s.requireModelReadTransaction(ctx)
	if err != nil {
		return uuid.Nil, err
	}
	pool, err := readLatestRoutePool(tx, releaseID)
	return pool.ID, err
}

// FrozenSaleAvailable checks the exact pool or a retired retail-only offer.
// Operation supplies the version it persisted and decides whether to fall back.
func (s *Store) FrozenSaleAvailable(ctx context.Context, sale application.FrozenSale) (bool, error) {
	tx, err := s.requireModelReadTransaction(ctx)
	if err != nil {
		return false, err
	}
	var exists int
	if sale.PoolVersionID != uuid.Nil {
		r := tx.Table("catalog.route_pool_ready AS ready").
			Select("1").
			Joins("JOIN catalog.model_release AS r ON r.id = ready.primary_release_id").
			Joins("JOIN catalog.model_profile AS m ON m.id = r.model_id AND m.capability = ?", sale.Capability).
			Joins("JOIN catalog.provider AS p ON p.id = m.provider_id AND NOT p.is_delete AND p.status <> 'archived'").
			Joins("JOIN catalog.provider_config_version AS cfg ON cfg.id = r.config_version_id").
			Joins("JOIN catalog.provider_preset_version AS pv ON pv.id = cfg.preset_version_id").
			Joins("JOIN catalog.provider_preset AS ps ON ps.id = pv.preset_id AND NOT ps.emergency_disabled AND NOT ps.archived").
			Where("ready.version_id = ? AND ready.mode = ? AND r.id = ? AND r.model_version_id = ? AND r.price_version_id = ? AND (p.region = 'domestic' OR ?)",
				sale.PoolVersionID, sale.Mode, sale.ReleaseID, sale.ModelVersionID, sale.PriceVersionID, sale.AllowOverseas).
			Limit(1).
			Scan(&exists)
		return r.RowsAffected > 0, r.Error
	}
	r := tx.Table("catalog.executable_release AS r").
		Select("1").
		Joins("JOIN catalog.model_profile AS m ON m.id = r.model_id AND m.capability = ?", sale.Capability).
		Joins("JOIN catalog.provider AS p ON p.id = m.provider_id AND (p.region = 'domestic' OR ?)", sale.AllowOverseas).
		Joins("JOIN catalog.verified_route_key AS key ON key.release_id = r.id AND key.mode = ?", sale.Mode).
		Where("r.id = ? AND r.status = 'retired' AND r.model_version_id = ? AND r.price_version_id = ?",
			sale.ReleaseID, sale.ModelVersionID, sale.PriceVersionID).
		Limit(1).
		Scan(&exists)
	return r.RowsAffected > 0, r.Error
}

// CommercialPriceReady checks for a live offer with a linked procurement tariff.
// Release publication has already validated the tariff.
func (s *Store) CommercialPriceReady(ctx context.Context, priceID *uuid.UUID) (bool, error) {
	tx, err := s.requireModelReadTransaction(ctx)
	if err != nil {
		return false, err
	}
	var exists int
	r := tx.Table("catalog.model_release AS r").
		Select("1").
		Joins("JOIN catalog.price_rule_version AS p ON p.id = r.price_version_id").
		Where("r.price_version_id = ? AND (r.status = 'active' OR EXISTS(SELECT 1 FROM catalog.executable_release e WHERE e.id = r.id)) AND NOT p.is_delete AND jsonb_exists(p.rule, 'procurement_price_version_id')", priceID).
		Limit(1).
		Scan(&exists)
	return r.RowsAffected > 0, r.Error
}

const trialReleaseState = `p.status<>'archived' AND m.status<>'archived'
 AND (r.status='draft' OR (r.status='active' AND m.status='active' AND m.active_release_id=r.id))`

func trialOfferQuery(tx *gorm.DB, releaseID uuid.UUID) *gorm.DB {
	return tx.Table("catalog.model_release AS r").
		Joins("JOIN catalog.model_profile AS m ON m.id = r.model_id").
		Joins("JOIN catalog.provider AS p ON p.id = m.provider_id").
		Joins("JOIN catalog.provider_config_version AS cfg ON cfg.id = r.config_version_id").
		Joins("JOIN catalog.provider_preset_version AS pv ON pv.id = cfg.preset_version_id").
		Joins("JOIN catalog.provider_preset AS preset ON preset.id = pv.preset_id").
		Joins("JOIN catalog.provider_credential AS key ON key.provider_id = p.id AND key.status = 'active' AND NOT key.is_delete").
		Where("r.id = ? AND NOT preset.emergency_disabled AND "+trialReleaseState, releaseID)
}

// LockTrialOffer checks the selected versions and limit before a trial freezes them.
// It locks the credential and preset after LockTrialQuoteModel locks the release,
// model and provider in the same transaction.
func (s *Store) LockTrialOffer(ctx context.Context, releaseID uuid.UUID, modelVersionID, priceVersionID *uuid.UUID, currency string, maxMicros int64) (bool, error) {
	tx, err := s.requireModelReadTransaction(ctx)
	if err != nil {
		return false, err
	}
	var present int
	read := trialOfferQuery(tx, releaseID).
		Select("1").
		Where("r.model_version_id = ? AND r.price_version_id = ? AND r.upstream_cost->>'currency' = ? AND (r.upstream_cost->>'max_micros')::bigint <= ?",
			modelVersionID, priceVersionID, currency, maxMicros).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "preset, key", Raw: true}}).
		Scan(&present)
	return read.RowsAffected == 1, read.Error
}

// LockTrialVersions rechecks the selected trial release and its region at confirmation.
func (s *Store) LockTrialVersions(ctx context.Context, releaseID uuid.UUID, allowOverseas bool) (application.QuoteVersions, error) {
	tx, err := s.requireModelReadTransaction(ctx)
	if err != nil {
		return application.QuoteVersions{}, err
	}
	var versions application.QuoteVersions
	read := trialOfferQuery(tx, releaseID).
		Select("r.model_version_id, r.price_version_id").
		Where("NOT m.is_delete AND NOT p.is_delete AND (? OR p.region = 'domestic')", allowOverseas).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "m, p, r, key, preset", Raw: true}}).
		Scan(&versions)
	if read.Error != nil {
		return application.QuoteVersions{}, read.Error
	}
	if read.RowsAffected != 1 {
		return application.QuoteVersions{}, nil
	}
	return versions, nil
}
