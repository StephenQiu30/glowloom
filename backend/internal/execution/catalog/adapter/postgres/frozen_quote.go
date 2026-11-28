package postgres

import (
	"context"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
)

// FrozenSaleAvailable checks the exact pool or a retired retail-only offer.
// Operation supplies the version it persisted and decides whether to fall back.
func (s *Store) FrozenSaleAvailable(ctx context.Context, sale application.FrozenSale) (bool, error) {
	tx, err := s.quoteTransaction(ctx)
	if err != nil {
		return false, err
	}
	var ready bool
	if sale.PoolVersionID != uuid.Nil {
		err := tx.Raw(`SELECT EXISTS(SELECT 1 FROM catalog.route_pool_ready ready
 JOIN catalog.model_release r ON r.id=ready.primary_release_id
 JOIN catalog.model_profile m ON m.id=r.model_id AND m.capability=?
 JOIN catalog.provider p ON p.id=m.provider_id AND NOT p.is_delete AND p.status<>'archived'
 JOIN catalog.provider_config_version cfg ON cfg.id=r.config_version_id
 JOIN catalog.provider_preset_version pv ON pv.id=cfg.preset_version_id
 JOIN catalog.provider_preset ps ON ps.id=pv.preset_id AND NOT ps.emergency_disabled AND NOT ps.archived
 WHERE ready.version_id=? AND ready.mode=? AND r.id=? AND r.model_version_id=?
 AND r.price_version_id=? AND (p.region='domestic' OR ?))`, sale.Capability, sale.PoolVersionID, sale.Mode,
			sale.ReleaseID, sale.ModelVersionID, sale.PriceVersionID, sale.AllowOverseas).Row().Scan(&ready)
		return ready, err
	}
	err = tx.Raw(`SELECT EXISTS(SELECT 1 FROM catalog.executable_release r
 JOIN catalog.model_profile m ON m.id=r.model_id AND m.capability=?
 JOIN catalog.provider p ON p.id=m.provider_id AND (p.region='domestic' OR ?)
 JOIN catalog.verified_route_key key ON key.release_id=r.id AND key.mode=?
 WHERE r.id=? AND r.status='retired' AND r.model_version_id=? AND r.price_version_id=?)`,
		sale.Capability, sale.AllowOverseas, sale.Mode, sale.ReleaseID, sale.ModelVersionID, sale.PriceVersionID).Row().Scan(&ready)
	return ready, err
}

// CommercialPriceReady checks for a live offer with a linked procurement tariff.
// Release publication has already validated the tariff.
func (s *Store) CommercialPriceReady(ctx context.Context, priceID *uuid.UUID) (bool, error) {
	tx, err := s.quoteTransaction(ctx)
	if err != nil {
		return false, err
	}
	var ready bool
	err = tx.Raw(`SELECT EXISTS(SELECT 1 FROM catalog.model_release r
 JOIN catalog.price_rule_version p ON p.id=r.price_version_id
 WHERE r.price_version_id=? AND (r.status='active' OR EXISTS(SELECT 1 FROM catalog.executable_release e WHERE e.id=r.id)) AND NOT p.is_delete
 AND jsonb_exists(p.rule,'procurement_price_version_id'))`, priceID).Row().Scan(&ready)
	return ready, err
}

const trialReleaseState = `p.status<>'archived' AND m.status<>'archived'
 AND (r.status='draft' OR (r.status='active' AND m.status='active' AND m.active_release_id=r.id))`

const trialOffer = `FROM catalog.model_release r
 JOIN catalog.model_profile m ON m.id=r.model_id JOIN catalog.provider p ON p.id=m.provider_id
 JOIN catalog.provider_config_version cfg ON cfg.id=r.config_version_id
 JOIN catalog.provider_preset_version pv ON pv.id=cfg.preset_version_id
 JOIN catalog.provider_preset preset ON preset.id=pv.preset_id
 JOIN catalog.provider_credential key ON key.provider_id=p.id AND key.status='active' AND NOT key.is_delete
 WHERE r.id=? AND NOT preset.emergency_disabled AND ` + trialReleaseState

// LockTrialOffer checks the selected versions and limit before a trial freezes them.
// It locks the credential and preset after LockTrialQuoteModel locks the release,
// model and provider in the same transaction.
func (s *Store) LockTrialOffer(ctx context.Context, releaseID uuid.UUID, modelVersionID, priceVersionID *uuid.UUID, currency string, maxMicros int64) (bool, error) {
	tx, err := s.quoteTransaction(ctx)
	if err != nil {
		return false, err
	}
	var present int
	read := tx.Raw(`SELECT 1 `+trialOffer+`
 AND r.model_version_id=? AND r.price_version_id=?
 AND r.upstream_cost->>'currency'=? AND (r.upstream_cost->>'max_micros')::bigint<=?
 FOR SHARE OF preset,key`, releaseID, modelVersionID, priceVersionID, currency, maxMicros).Scan(&present)
	return read.RowsAffected == 1, read.Error
}

// LockTrialVersions rechecks the selected trial release and its region at confirmation.
func (s *Store) LockTrialVersions(ctx context.Context, releaseID uuid.UUID, allowOverseas bool) (application.QuoteVersions, error) {
	tx, err := s.quoteTransaction(ctx)
	if err != nil {
		return application.QuoteVersions{}, err
	}
	var versions application.QuoteVersions
	read := tx.Raw(`SELECT r.model_version_id,r.price_version_id `+trialOffer+`
 AND NOT m.is_delete AND NOT p.is_delete AND (? OR p.region='domestic')
 FOR SHARE OF m,p,r,key,preset`, releaseID, allowOverseas).Scan(&versions)
	if read.Error != nil {
		return application.QuoteVersions{}, read.Error
	}
	if read.RowsAffected != 1 {
		return application.QuoteVersions{}, nil
	}
	return versions, nil
}
