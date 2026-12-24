package postgres

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type onboardingAdmission func(context.Context, *gorm.DB, domain.Call) error

// WithOnboarding binds a worker store to one approved validation and its media preparation.
func (s *Store) WithOnboarding(id uuid.UUID, prepare func(context.Context, *gorm.DB, domain.Call) error) *Store {
	bound := *s
	bound.onboarding = id
	bound.prepareOnboarding = prepare
	return &bound
}

func (s *Store) checkOnboardingCall(ctx context.Context, tx *gorm.DB, call domain.Call) error {
	if s.onboarding == uuid.Nil || call.Run != s.onboarding || call.Origin != application.OnboardingOrigin || call.Actor != s.actor.ID {
		return domain.ErrForbidden
	}
	if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
		return err
	}
	row, work, err := loadOnboarding(tx, s.onboarding, true)
	if err != nil {
		return err
	}
	if row.State != "verifying" || work.Plan.Method != "" || work.Actor.ID != call.Actor || work.Input.Scope != call.Scope ||
		work.Input.Project != call.Project || work.Model.ID != call.Model.ID {
		return domain.ErrForbidden
	}
	bound, err := application.PurchaseBound(work.Model, work.Input.Route.Purchase)
	if err != nil || bound > work.Plan.PurchaseMicros/int64(len(work.Plan.Probes)) {
		return domain.ErrBudget
	}
	for i, probe := range work.Plan.Probes {
		expected, err := application.OnboardingCall(work.Input, work.Model, work.Actor.ID, probe, i)
		if err == nil && expected.ID == call.ID && expected.Hash == call.Hash && expected.Key == call.Key {
			return checkPrevious(tx, row, work.Model)
		}
	}
	return domain.ErrForbidden
}

// PublishVerified enables the complete candidate and preserves the previous version until commit.
func (s *Store) PublishVerified(ctx context.Context, id uuid.UUID) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		_, work, err := loadOnboarding(tx, id, false)
		if err != nil {
			return err
		}
		if err := lockAlias(tx, work.Model.Name); err != nil {
			return err
		}
		row, work, err := loadOnboarding(tx, id, true)
		if err != nil || row.State != "verifying" {
			return err
		}
		if work.Plan.Method != "" {
			return domain.ErrForbidden
		}
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if work.Actor.ID != s.actor.ID {
			return domain.ErrForbidden
		}
		if err = checkPrevious(tx, row, work.Model); err != nil {
			if errors.Is(err, domain.ErrConflict) {
				return tx.Table("ai.onboarding").Where("id=?", id).Update("state", "stale").Error
			}
			return err
		}
		for i, probe := range work.Plan.Probes {
			call, err := application.OnboardingCall(work.Input, work.Model, work.Actor.ID, probe, i)
			if err != nil {
				return err
			}
			record, err := onboardingRecord(tx, call)
			if err != nil {
				return err
			}
			if record.State != "settled" || !application.ProbePassed(work.Model.Protocol, probe, record.Receipt) {
				return domain.ErrUnknown
			}
			if record.Receipt.PurchaseMicros > work.Plan.PurchaseMicros/int64(len(work.Plan.Probes)) {
				return domain.ErrBudget
			}
			if work.Model.Protocol == "media" {
				var count int64
				if err := tx.Table("ai.output").Where("request_id=? AND state IN ('pending','ready')", call.ID).Limit(1).Count(&count).Error; err != nil {
					return err
				}
				if count == 0 {
					return domain.ErrUnknown
				}
			}
		}

		return activateOnboarding(tx, row, work)
	})
}

func activateOnboarding(tx *gorm.DB, row onboardingRow, work OnboardingWork) error {
	id := row.ID
	if err := lockOnboardingModels(tx, row); err != nil {
		return err
	}
	// Check and hold the precise credential and route through alias activation.
	route := work.Input.Route
	var eligible struct{ ID uuid.UUID }
	q := tx.Table("ai.route AS r").
		Select("r.id").
		Joins("JOIN ai.credential c ON c.id=r.credential_id").
		Where("r.id=? AND r.deleted_at IS NULL AND r.model_id=? AND NOT r.enabled AND c.state='active'", route.ID, work.Model.ID).
		Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "r", Raw: true}, Options: "FOR SHARE OF c"}).
		Scan(&eligible)
	if q.Error != nil {
		return q.Error
	}
	if eligible.ID != route.ID {
		return domain.ErrUnavailable
	}
	if work.Input.Replacement != uuid.Nil {
		changed := tx.Table("ai.route").Where("id=? AND model_id=? AND enabled", work.Input.Replacement, work.Model.ID).Update("enabled", false)
		if changed.Error != nil {
			return changed.Error
		}
		if changed.RowsAffected != 1 {
			return tx.Table("ai.onboarding").Where("id=?", id).Update("state", "stale").Error
		}
	}
	if row.PreviousModelID != nil && *row.PreviousModelID != work.Model.ID {
		if err := tx.Table("ai.model").Where("id=? AND enabled", *row.PreviousModelID).Update("enabled", false).Error; err != nil {
			return err
		}
	}
	if err := tx.Table("ai.model").Where("id=?", work.Model.ID).Updates(map[string]any{"enabled": true, "draft": false}).Error; err != nil {
		return err
	}
	if err := tx.Table("ai.route").Where("id=?", id).Update("enabled", true).Error; err != nil {
		return err
	}
	if work.Input.CredentialRoute == uuid.Nil && work.Model.PresetKey != "" && route.Credential != uuid.NewSHA1(id, []byte("credential")) {
		if err := tx.Table("ai.supplier_binding").
			Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "account_id"}, {Name: "preset_key"}},
				DoUpdates: clause.Assignments(map[string]any{"route_id": gorm.Expr("EXCLUDED.route_id"), "state": "active"}),
			}).
			Create(map[string]any{
				"account_id": route.Supplier,
				"preset_key": work.Model.PresetKey,
				"route_id":   id,
				"state":      "active",
			}).Error; err != nil {
			return err
		}
	}
	return tx.Table("ai.onboarding").Where("id=?", id).Update("state", "active").Error
}

// RollbackOnboarding stops this verified route and restores a still-qualified predecessor.
func (s *Store) RollbackOnboarding(ctx context.Context, id uuid.UUID) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		_, work, err := loadOnboarding(tx, id, false)
		if err != nil {
			return err
		}
		if err := lockAlias(tx, work.Model.Name); err != nil {
			return err
		}
		row, work, err := loadOnboarding(tx, id, true)
		if err != nil || row.State == "rolled_back" {
			return err
		}
		live, err := activeModel(tx, work.Model)
		if err != nil {
			return err
		}
		if row.State != "active" || live.ID != work.Model.ID {
			return domain.ErrConflict
		}
		if err := lockOnboardingModels(tx, row); err != nil {
			return err
		}
		disabled := tx.Table("ai.route").Where("id=? AND enabled", id).Update("enabled", false)
		if disabled.Error != nil {
			return disabled.Error
		}
		if disabled.RowsAffected != 1 {
			return domain.ErrConflict
		}
		// A route-only addition may have other live channels. Keep their model
		// alias and restore the exact replaced route when its key is still valid.
		if work.Input.Replacement != uuid.Nil {
			if _, err := enableEligibleRoute(tx, work.Model, work.Input.Replacement); err != nil {
				return err
			}
		}
		remaining, err := qualifiedRoute(tx, work.Model)
		if err != nil {
			return err
		}
		if !remaining {
			if err := tx.Table("ai.model").Where("id=?", work.Model.ID).Update("enabled", false).Error; err != nil {
				return err
			}
			if row.PreviousModelID != nil && *row.PreviousModelID != work.Model.ID {
				var previous struct{ Document platformdb.JSONB }
				q := tx.Table("ai.model").
					Select("document").
					Where("id=? AND NOT draft", *row.PreviousModelID).
					Clauses(clause.Locking{Strength: "UPDATE"}).
					Scan(&previous)
				if q.Error != nil {
					return q.Error
				}
				var model domain.Model
				if q.RowsAffected == 1 && json.Unmarshal(previous.Document, &model) == nil {
					ok, err := qualifiedRoute(tx, model)
					if err != nil {
						return err
					}
					if ok {
						if err := tx.Table("ai.model").Where("id=?", model.ID).Update("enabled", true).Error; err != nil {
							return err
						}
					}
				}
			}
		}
		return tx.Table("ai.onboarding").Where("id=?", id).Update("state", "rolled_back").Error
	})
}

func enableEligibleRoute(tx *gorm.DB, model domain.Model, id uuid.UUID) (bool, error) {
	var row struct{ Document platformdb.JSONB }
	q := tx.Table("ai.route AS r").
		Select("r.document").
		Joins("JOIN ai.credential c ON c.id=r.credential_id").
		Where("r.id=? AND r.deleted_at IS NULL AND r.model_id=? AND c.state='active'", id, model.ID).
		Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "r", Raw: true}, Options: "FOR SHARE OF c"}).
		Scan(&row)
	if q.Error != nil || q.RowsAffected != 1 {
		return false, q.Error
	}
	if !withinPurchaseCap(model, row.Document) {
		return false, nil
	}
	return true, tx.Table("ai.route").Where("id=?", id).Update("enabled", true).Error
}

func qualifiedRoute(tx *gorm.DB, model domain.Model) (bool, error) {
	var routes []struct{ Document platformdb.JSONB }
	err := tx.Table("ai.route AS r").
		Select("r.document").
		Joins("JOIN ai.credential c ON c.id=r.credential_id").
		Where("r.model_id=? AND r.enabled AND c.state='active'", model.ID).
		Order("r.id").
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "r,c", Raw: true}}).
		Scan(&routes).Error
	for _, route := range routes {
		if withinPurchaseCap(model, route.Document) {
			return true, err
		}
	}
	return false, err
}

func withinPurchaseCap(model domain.Model, document []byte) bool {
	var route domain.Route
	if json.Unmarshal(document, &route) != nil || route.Protocol != model.Protocol || route.ModelID != model.ID {
		return false
	}
	cost, err := application.PurchaseBound(model, route.Purchase)
	return err == nil && cost <= model.PurchaseCap
}

func lockOnboardingModels(tx *gorm.DB, row onboardingRow) error {
	var rows []struct{ ID uuid.UUID }
	return tx.Table("ai.model").
		Select("id").
		Where("id IN (?,?)", row.ModelID, row.PreviousModelID).
		Order("id").
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&rows).Error
}
