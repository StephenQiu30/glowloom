package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func verifyCopyProjectCover(ctx context.Context, tx *gorm.DB, actor identityapp.Principal, job domain.ProjectCopyJob, owner application.ProjectCopyCoverOwner) error {
	frozen, err := readFrozenCopyWorkspace(tx, job)
	if err != nil {
		return err
	}
	var actual struct{ CoverAssetID *uuid.UUID }
	read := tx.Table("workspace.project").
		Select("cover_asset_id").
		Where("id = ? AND org_id = ? AND status = ? AND NOT is_delete", job.TargetProjectID, job.OrgID, "copying").
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&actual)
	if read.Error != nil {
		return read.Error
	}
	if read.RowsAffected != 1 || !application.SameProjectCover(frozen.Target.CoverAssetID, actual.CoverAssetID) {
		return application.ErrProjectCoverUnavailable
	}
	if actual.CoverAssetID == nil {
		return nil
	}
	if owner == nil {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	return owner.Verify(ctx, actor, copyMediaBinding(job), frozen.Target.CoverAssetID, actual.CoverAssetID)
}

// The mapped asset has an actual foreign-key identity only after media registration.
// Bind it in that checkpoint's transaction while the target remains unpublished.
func bindCopyProjectCover(ctx context.Context, tx *gorm.DB, actor identityapp.Principal, job domain.ProjectCopyJob, owner application.ProjectCopyCoverOwner) error {
	frozen, err := readFrozenCopyWorkspace(tx, job)
	if err != nil {
		return err
	}
	if frozen.Target.CoverAssetID == nil {
		return nil
	}
	if owner == nil {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	if err := owner.Verify(ctx, actor, copyMediaBinding(job), frozen.Target.CoverAssetID, frozen.Target.CoverAssetID); err != nil {
		return err
	}
	written := tx.Table("workspace.project").
		Where("id = ? AND org_id = ? AND status = ? AND NOT is_delete AND cover_asset_id IS NULL",
			job.TargetProjectID, job.OrgID, "copying").
		Update("cover_asset_id", frozen.Target.CoverAssetID)
	if written.Error != nil {
		return written.Error
	}
	if written.RowsAffected != 1 {
		return domain.ErrProjectCopyStateConflict
	}
	return nil
}
