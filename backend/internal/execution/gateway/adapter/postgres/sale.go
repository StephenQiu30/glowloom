package postgres

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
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
			var locked struct{ ID uuid.UUID }
			if err := tx.Table("ai.model").Select("id").Where("id=?", id).Clauses(clause.Locking{Strength: "UPDATE"}).Scan(&locked).Error; err != nil {
				return err
			}
		}
		var row struct{ Document platformdb.JSONB }
		q := tx.Table("ai.available_model").Select("document").Where("id=?", id).Scan(&row)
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
		return tx.Table("ai.model_sale").Create(map[string]any{
			"model_id": id,
			"version":  model.SaleVersion,
			"price":    platformdb.MarshalJSONB(next, "{}"),
			"actor_id": s.actor.ID,
		}).Error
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
	model := platformdb.MarshalJSONB(call.Model, "{}")
	q := tx.Table("ai.model").
		Select("enabled, document=?::jsonb AS matches", model).
		Where("id=?", call.Model.ID).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&row)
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
		if err := tx.Table("ai.model_current").Select("document=?::jsonb", model).Where("id=?", call.Model.ID).Row().Scan(&current); err != nil {
			return err
		}
	}
	if current {
		return nil
	}
	if useQuote {
		var count int64
		if err := tx.Table("ai.quote").
			Where("id=? AND scope_id=? AND actor_id=? AND input_hash=? AND contract->'Model'=?::jsonb AND contract->>'Origin' IS DISTINCT FROM ? AND expires_at>clock_timestamp()",
				call.ID, call.Scope, call.Actor, call.Hash, model, application.OnboardingOrigin).
			Limit(1).
			Count(&count).Error; err != nil {
			return err
		}
		if count > 0 {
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
		var locked struct{ ID uuid.UUID }
		if err := tx.Table("ai.route").Select("id").Where("id=? AND deleted_at IS NULL", id).Clauses(clause.Locking{Strength: "UPDATE"}).Scan(&locked).Error; err != nil {
			return err
		}
		var row struct{ Route, Model platformdb.JSONB }
		q := tx.Table("ai.route_current AS r").
			Select("r.document AS route,m.document AS model").
			Joins("JOIN ai.model m ON m.id=r.model_id").
			Where("r.id=? AND r.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM ai.onboarding o WHERE o.id=r.id AND o.state='verifying')", id).
			Scan(&row)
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
		return tx.Table("ai.route_purchase").Create(map[string]any{
			"route_id": id,
			"version":  route.PurchaseVersion,
			"price":    platformdb.MarshalJSONB(route.Purchase, "{}"),
			"actor_id": s.actor.ID,
		}).Error
	})
	return route, err
}
