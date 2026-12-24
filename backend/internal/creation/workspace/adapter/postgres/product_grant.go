package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func ownBrief(tx *gorm.DB, actor, project, brief uuid.UUID) error {
	var count int64
	if err := tx.Table("workspace.product_brief").
		Where("id = ? AND project_id = ? AND actor_id = ?", brief, project, actor).
		Limit(1).Count(&count).Error; err != nil {
		return fmt.Errorf("check product author: %w", err)
	}
	if count == 0 {
		return app.ErrBriefUnavailable
	}
	return nil
}

// Share requires current write access to both projects, in a consistent lock
// order. A recipient cannot delegate the source project or its media.
func (s *ProductCatalog) Share(ctx context.Context, actor identity.Principal, project, brief uuid.UUID, in app.ProductShare) (app.ProductPlacement, error) {
	if in.RequestID == uuid.Nil || in.TargetProjectID == uuid.Nil || in.TargetProjectID == project || in.ImageID == uuid.Nil || in.ImageRevision < 1 {
		return app.ProductPlacement{}, app.ErrBriefInvalid
	}
	id, digest, err := productKey(project, actor.ID, in.RequestID, struct {
		Brief uuid.UUID
		Share app.ProductShare
	}{brief, in})
	if err != nil {
		return app.ProductPlacement{}, err
	}
	first, second := project, in.TargetProjectID
	if first.String() > second.String() {
		first, second = second, first
	}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for _, pid := range []uuid.UUID{first, second} {
			if _, err := s.access(tx).Authorize(ctx, actor, pid, true); err != nil {
				return err
			}
		}
		if err := ownBrief(tx, actor.ID, project, brief); err != nil {
			return err
		}
		source, err := s.ReadLocked(ctx, tx, project, brief)
		if err != nil {
			return err
		}
		found, err := existingPlacement(tx, id, digest)
		if err != nil {
			return err
		}
		if found {
			_, err = s.ReadLocked(ctx, tx, in.TargetProjectID, id)
			return err
		}
		var dupCount int64
		if err := tx.Table("workspace.product_placement").
			Where("brief_id = ? AND project_id = ? AND withdrawn_at IS NULL", brief, in.TargetProjectID).
			Limit(1).Count(&dupCount).Error; err != nil {
			return fmt.Errorf("check active product placement: %w", err)
		}
		if dupCount > 0 {
			return app.ErrBriefConflict
		}
		approved, err := s.image(ctx, tx, project, source.ImageID, source.ImageRevision)
		if err != nil {
			return err
		}
		target, err := s.image(ctx, tx, in.TargetProjectID, in.ImageID, in.ImageRevision)
		if err != nil {
			return err
		}
		if approved != target {
			return app.ErrBriefConflict
		}
		return addPlacement(tx, id, brief, in.TargetProjectID, actor.ID, in.ImageID, in.ImageRevision, target, digest)
	})
	if err != nil {
		return app.ProductPlacement{}, err
	}
	return app.ProductPlacement{ID: id, ProjectID: in.TargetProjectID}, nil
}

// Placements returns only the recipient projects of this author's version.
func (s *ProductCatalog) Placements(ctx context.Context, actor identity.Principal, project, brief uuid.UUID) ([]app.ProductPlacement, error) {
	out := []app.ProductPlacement{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := s.access(tx).Authorize(ctx, actor, project, false); err != nil {
			return err
		}
		if err := ownBrief(tx, actor.ID, project, brief); err != nil {
			return err
		}
		if err := tx.Table("workspace.product_placement").
			Select("id, project_id").
			Where("brief_id = ? AND id <> brief_id AND withdrawn_at IS NULL", brief).
			Order("id").
			Scan(&out).Error; err != nil {
			return fmt.Errorf("list product placements: %w", err)
		}
		return nil
	})
	return out, err
}

// Withdraw works even when the original asset has been retired. Authorizing
// only the origin also permits revocation after losing target project access.
func (s *ProductCatalog) Withdraw(ctx context.Context, actor identity.Principal, project, brief, id uuid.UUID) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := s.access(tx).Authorize(ctx, actor, project, true); err != nil {
			return err
		}
		if err := ownBrief(tx, actor.ID, project, brief); err != nil {
			return err
		}
		var existsCount int64
		if err := tx.Table("workspace.product_placement").
			Where("id = ? AND brief_id = ?", id, brief).
			Limit(1).Count(&existsCount).Error; err != nil {
			return fmt.Errorf("check placement to withdraw: %w", err)
		}
		if existsCount == 0 {
			return app.ErrBriefUnavailable
		}
		if err := tx.Table("workspace.product_placement").
			Where("brief_id = ? AND (id = ? OR brief_id = ?) AND withdrawn_at IS NULL", brief, id, id).
			Updates(map[string]any{
				"withdrawn_at": gorm.Expr("now()"),
				"withdrawn_by": actor.ID,
			}).Error; err != nil {
			return fmt.Errorf("withdraw product placement: %w", err)
		}
		return nil
	})
}
