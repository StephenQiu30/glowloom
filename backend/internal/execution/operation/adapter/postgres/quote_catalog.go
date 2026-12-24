package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	catalogapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ReadCurrentQuoteCatalog reads the currently usable model and effective price
// for a quoted operation. Nil IDs mean unavailable, so callers can calculate
// quote freshness reasons. Confirmation must repeat this read in its write
// transaction; this standalone read is only for preflight and testing.
func (s *Store) ReadCurrentQuoteCatalog(ctx context.Context, actor identityapp.Principal, quoted domain.Operation, at time.Time) (*uuid.UUID, *uuid.UUID, error) {
	if s == nil || s.db == nil {
		return nil, nil, ErrUnavailable
	}
	if err := quoted.Validate(); err != nil {
		return nil, nil, err
	}
	if at.IsZero() {
		return nil, nil, application.ErrInvalidQuoteCurrentFacts
	}
	var modelID, priceID *uuid.UUID
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireProject(tx, actor, quoted.ProjectID, false); err != nil {
			return err
		}
		var project struct{ AllowOverseasModels bool }
		result := tx.Table("workspace.project").
			Select("allow_overseas_models").
			Where("id = ? AND org_id = ? AND status = ? AND NOT is_delete", quoted.ProjectID, actor.OrgID, "active").
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&project)
		if result.Error != nil {
			return fmt.Errorf("read quote project policy: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrNotFound
		}
		if quoted.ModelProfileVersionID == nil {
			return domain.ErrInvalidOperation
		}
		trial, trialModel, trialPrice, err := s.currentTrialCatalog(ctx, tx, actor, quoted, project.AllowOverseasModels)
		if err != nil {
			return err
		}
		if trial {
			modelID, priceID = trialModel, trialPrice
			return nil
		}
		var frozen catalogapp.FrozenSale
		if err := tx.Table("operation.provider_binding binding").
			Select("binding.release_id, pool.version_id AS pool_version_id").
			Joins("LEFT JOIN operation.route_pool_binding pool ON pool.operation_id = binding.operation_id").
			Where("binding.operation_id = ?", quoted.ID).
			Scan(&frozen).Error; err != nil {
			return err
		}
		selection, err := s.quoteCatalog(tx)
		if err != nil {
			return err
		}
		if frozen.PoolVersionID != uuid.Nil || frozen.ReleaseID != uuid.Nil {
			frozen.ModelVersionID, frozen.PriceVersionID = *quoted.ModelProfileVersionID, quoted.PriceRuleVersionID
			frozen.Capability, frozen.Mode, frozen.AllowOverseas = quoted.Capability, quoted.Mode, project.AllowOverseasModels
			ready, err := selection.FrozenSaleAvailable(ctx, frozen)
			if err != nil {
				return err
			}
			if ready {
				modelID, priceID = quoted.ModelProfileVersionID, quoted.PriceRuleVersionID
				return nil
			}
			// Only the persisted pool may serve a quote already bound to one.
			if frozen.PoolVersionID != uuid.Nil {
				return nil
			}
		}
		current, err := selection.LockQuoteVersions(ctx, *quoted.ModelProfileVersionID, quoted.Capability, quoted.Mode, project.AllowOverseasModels, at)
		if err != nil {
			return err
		}
		if current.ReleaseID == nil || (frozen.ReleaseID != uuid.Nil && *current.ReleaseID == frozen.ReleaseID) {
			if current.ModelVersionID == nil {
				return nil
			}
			releaseID := uuid.Nil
			if current.ReleaseID != nil {
				releaseID = *current.ReleaseID
			}
			available, err := s.availableForExecution(tx, *current.ModelVersionID, releaseID, quoted.Mode)
			if err != nil {
				return err
			}
			if !available {
				return nil
			}
			modelID, priceID = current.ModelVersionID, current.PriceVersionID
		}
		return nil
	})
	if err != nil {
		return nil, nil, fmt.Errorf("read quote catalog: %w", err)
	}
	return modelID, priceID, nil
}

func (s *Store) commercialPriceReady(ctx context.Context, tx *gorm.DB, priceID *uuid.UUID) (bool, error) {
	selection, err := s.quoteCatalog(tx)
	if err != nil {
		return false, err
	}
	return selection.CommercialPriceReady(ctx, priceID)
}
