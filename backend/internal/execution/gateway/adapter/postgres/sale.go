package postgres

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// SaleChange changes the price of an existing release without replacing its routes.
type SaleChange struct {
	Version          int64        `json:"version"`
	PricingMode      string       `json:"pricing_mode,omitempty"`
	ExpectedSnapshot string       `json:"expected_snapshot,omitempty"`
	Price            domain.Price `json:"price"`
}

// proposedPrice treats the caller's source metadata as display-only. Explicit
// supplier pricing resolves the server-owned version the administrator saw.
func proposedPrice(tx *gorm.DB, model domain.Model, current domain.Price, change SaleChange, route *domain.Route) (domain.Price, error) {
	next := change.Price
	next.Source = nil
	switch change.PricingMode {
	case "supplier":
		key := model.PresetKey
		resolution := ""
		if model.VideoMetering != nil {
			resolution = model.VideoMetering.Resolution
		}
		if current.Source != nil && current.Source.Mode == "supplier" {
			key = current.Source.PresetKey
			resolution = current.Source.Resolution
		}
		base, err := resolvePresetPrice(tx, key, resolution)
		if err != nil {
			return domain.Price{}, err
		}
		if base.Source.Snapshot != change.ExpectedSnapshot {
			return domain.Price{}, domain.ErrConflict
		}
		if route != nil && (route.UpstreamModel != base.Source.Upstream || strings.TrimRight(route.BaseURL, "/") != strings.TrimRight(base.Source.BaseURL, "/")) {
			return domain.Price{}, domain.ErrInvalid
		}
		if next.Multiplier != "" {
			base.Multiplier = next.Multiplier
		}
		if next.Discount != "" {
			base.Discount = next.Discount
		}
		return base, nil
	case "custom":
		return domain.CustomPrice(next), nil
	case "":
		// Older clients submit a full price without a source policy. Preserve
		// the stored base when they only edit factors, including legacy prices.
		prior := current
		prior.Source = nil
		prior.Multiplier, prior.Discount = next.Multiplier, next.Discount
		if reflect.DeepEqual(prior, next) {
			next.Source = current.Source
			return next, nil
		}
		return domain.CustomPrice(next), nil
	default:
		return domain.Price{}, domain.ErrInvalid
	}
}

// ModelSale validates a proposed price against the currently available release.
func (s *Store) ModelSale(ctx context.Context, id uuid.UUID, change SaleChange, publish bool) (domain.Model, error) {
	var model domain.Model
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if publish {
			if err := tx.Exec("SELECT id FROM ai.model WHERE id=? FOR UPDATE", id).Error; err != nil {
				return err
			}
		}
		var row struct{ Document []byte }
		q := tx.Raw("SELECT document FROM ai.available_model WHERE id=?", id).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 || json.Unmarshal(row.Document, &model) != nil {
			return domain.ErrUnavailable
		}
		if model.SaleVersion != change.Version {
			return domain.ErrConflict
		}
		next, err := proposedPrice(tx, model, model.Price, change, nil)
		if err != nil {
			return err
		}
		if !model.Price.SameSaleMeter(next) {
			return domain.ErrInvalid
		}
		unchanged := string(mustJSON(model.Price)) == string(mustJSON(next))
		model.Price = next
		if err := model.Validate(); err != nil {
			return err
		}
		if !publish || unchanged {
			return nil
		}
		model.SaleVersion++
		return tx.Exec("INSERT INTO ai.model_sale(model_id,version,price,actor_id) VALUES(?,?,?::jsonb,?)",
			id, model.SaleVersion, string(mustJSON(next)), s.actor.ID).Error
	})
	return model, err
}

// checkCallSale accepts the current exact contract or the caller's unexpired
// frozen quote. Onboarding probes use the immutable model configuration.
func checkCallSale(tx *gorm.DB, call domain.Call, verification, useQuote bool) error {
	var row struct {
		Enabled bool
		Matches bool
	}
	model := string(mustJSON(call.Model))
	q := tx.Raw("SELECT enabled, document=?::jsonb AS matches FROM ai.model WHERE id=? FOR SHARE", model, call.Model.ID).Scan(&row)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 {
		return domain.ErrUnavailable
	}
	if verification {
		if row.Matches {
			return nil
		}
		return domain.ErrUnavailable
	}
	var current bool
	if row.Enabled {
		if err := tx.Raw("SELECT document=?::jsonb FROM ai.model_current WHERE id=?", model, call.Model.ID).Row().Scan(&current); err != nil {
			return err
		}
	}
	if current {
		return nil
	}
	if useQuote {
		if err := tx.Raw(`SELECT EXISTS(SELECT 1 FROM ai.quote WHERE id=? AND scope_id=? AND actor_id=? AND input_hash=?
 AND contract->'Model'=?::jsonb AND contract->>'Origin' IS DISTINCT FROM ?
 AND expires_at>clock_timestamp())`, call.ID, call.Scope, call.Actor, call.Hash, model, application.OnboardingOrigin).Row().Scan(&current); err != nil {
			return err
		}
		if current {
			return nil
		}
	}
	return domain.ErrUnavailable
}

// PublishRoutePurchase updates procurement pricing for future attempts.
func (s *Store) PublishRoutePurchase(ctx context.Context, id uuid.UUID, change SaleChange) (domain.Route, error) {
	var route domain.Route
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if err := tx.Exec("SELECT id FROM ai.route WHERE id=? AND deleted_at IS NULL FOR UPDATE", id).Error; err != nil {
			return err
		}
		var row struct{ Route, Model []byte }
		q := tx.Raw(`SELECT r.document AS route,m.document AS model FROM ai.route_current r
 JOIN ai.model m ON m.id=r.model_id
 WHERE r.id=? AND r.deleted_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM ai.onboarding o WHERE o.id=r.id AND o.state='verifying')`, id).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		var model domain.Model
		if q.RowsAffected != 1 || json.Unmarshal(row.Route, &route) != nil || json.Unmarshal(row.Model, &model) != nil {
			return domain.ErrUnavailable
		}
		if route.PurchaseVersion != change.Version {
			return domain.ErrConflict
		}
		next, err := proposedPrice(tx, model, route.Purchase, change, &route)
		if err != nil {
			return err
		}
		if next.ExplicitFree || next.Validate() != nil || !route.Purchase.SameSaleMeter(next) {
			return domain.ErrInvalid
		}
		if string(mustJSON(route.Purchase)) == string(mustJSON(next)) {
			return nil
		}
		route.Purchase = next
		bound, err := application.PurchaseBound(model, route.Purchase)
		if err != nil || bound > model.PurchaseCap {
			return domain.ErrBudget
		}
		route.PurchaseVersion++
		return tx.Exec("INSERT INTO ai.route_purchase(route_id,version,price,actor_id) VALUES(?,?,?::jsonb,?)",
			id, route.PurchaseVersion, string(mustJSON(route.Purchase)), s.actor.ID).Error
	})
	return route, err
}
