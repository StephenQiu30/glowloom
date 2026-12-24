package postgres

import (
	"context"
	"reflect"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// CopyPlacementFreeze binds personal classification without changing project content identity.
type CopyPlacementFreeze struct {
	Placement      domain.FolderPlacement
	FolderRevision int64
}
type copyPlacementSnapshot struct {
	Source               domain.FolderPlacement
	SourceFolderRevision int64
	Target               domain.FolderPlacement
}

func requireCopyPlacementTransaction(tx *gorm.DB) error {
	if tx == nil || tx.Statement == nil {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	if _, ok := tx.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	return nil
}

// FreezeCopyPlacement runs after the actor library lock and before the source project lock.
func FreezeCopyPlacement(ctx context.Context, tx *gorm.DB, actor identityapp.Principal, source uuid.UUID, expect *application.CopyPlacementExpectation) (CopyPlacementFreeze, error) {
	if err := requireCopyPlacementTransaction(tx); err != nil {
		return CopyPlacementFreeze{}, err
	}
	if source == uuid.Nil || expect != nil && expect.Validate() != nil {
		return CopyPlacementFreeze{}, domain.ErrInvalidProjectCopy
	}
	tx = tx.WithContext(ctx)
	p, err := readPlacement(tx, actor, source)
	if err != nil {
		return CopyPlacementFreeze{}, err
	}
	out := CopyPlacementFreeze{Placement: p}
	if p.FolderID != nil {
		f, err := readFolder(tx, actor, *p.FolderID, false)
		if err != nil {
			return out, err
		}
		out.FolderRevision = f.Revision
	}
	if expect != nil && (expect.ExpectedPlacementRevision != p.Revision || !reflect.DeepEqual(expect.FolderID, p.FolderID) || expect.ExpectedFolderRevision != out.FolderRevision) {
		return CopyPlacementFreeze{}, domain.ErrProjectFolderRevisionConflict
	}
	return out, nil
}

// AttachCopyPlacement admits the invisible target in the same transaction and updates membership CAS.
func AttachCopyPlacement(ctx context.Context, tx *gorm.DB, actor identityapp.Principal, target uuid.UUID, frozen CopyPlacementFreeze, now time.Time) (domain.FolderPlacement, error) {
	if err := requireCopyPlacementTransaction(tx); err != nil {
		return domain.FolderPlacement{}, err
	}
	source := frozen.Placement
	if source.Validate() != nil || source.OrgID != actor.OrgID || source.ActorID != actor.ID || target == uuid.Nil || target == source.ProjectID || now.IsZero() || source.FolderID == nil && frozen.FolderRevision != 0 || source.FolderID != nil && frozen.FolderRevision < 1 {
		return domain.FolderPlacement{}, domain.ErrInvalidProjectCopy
	}
	tx = tx.WithContext(ctx)
	if source.FolderID != nil {
		write := tx.Table("workspace.project_folder").
			Where("id = ? AND org_id = ? AND actor_id = ? AND owner_scope_id = ? AND revision = ? AND revision < 2147483647 AND NOT is_delete",
				*source.FolderID, actor.OrgID, actor.ID, actor.ScopeID, frozen.FolderRevision).
			Updates(map[string]any{
				"revision":    gorm.Expr("revision + 1"),
				"update_time": now,
			})
		if write.Error != nil {
			return domain.FolderPlacement{}, write.Error
		}
		if write.RowsAffected != 1 {
			return domain.FolderPlacement{}, domain.ErrProjectFolderRevisionConflict
		}
	}
	out := domain.FolderPlacement{OrgID: actor.OrgID, ActorID: actor.ID, ProjectID: target, FolderID: source.FolderID, Revision: 1}
	// Verifying the just-created copying target prevents accidental attachment of an unrelated project.
	var targetCount int64
	if err := tx.Table("workspace.project").
		Where("id = ? AND org_id = ? AND owner_scope_id = ? AND status = ? AND NOT is_delete",
			target, actor.OrgID, actor.ScopeID, "copying").
		Limit(1).Count(&targetCount).Error; err != nil {
		return domain.FolderPlacement{}, err
	}
	if targetCount != 1 {
		return domain.FolderPlacement{}, domain.ErrInvalidProjectCopy
	}
	write := tx.Create(&projectFolderPlacementRecord{
		OrgID:        actor.OrgID,
		OwnerScopeID: actor.ScopeID,
		ActorID:      actor.ID,
		ProjectID:    target,
		FolderID:     source.FolderID,
		Revision:     1,
		CreateTime:   now,
		UpdateTime:   now,
	})
	if write.Error != nil {
		return domain.FolderPlacement{}, write.Error
	}
	if write.RowsAffected != 1 {
		return domain.FolderPlacement{}, domain.ErrInvalidProjectCopy
	}
	return out, nil
}

func verifyCopyPlacement(tx *gorm.DB, job domain.ProjectCopyJob, frozen copyPlacementSnapshot) error {
	source, target := frozen.Source, frozen.Target
	if source.Validate() != nil || target.Validate() != nil || source.OrgID != job.OrgID || source.ActorID != job.ActorID || source.ProjectID != job.SourceProjectID || target.OrgID != job.OrgID || target.ActorID != job.ActorID || target.ProjectID != job.TargetProjectID || target.Revision != 1 || !reflect.DeepEqual(source.FolderID, target.FolderID) || source.FolderID == nil && frozen.SourceFolderRevision != 0 || source.FolderID != nil && frozen.SourceFolderRevision < 1 {
		return domain.ErrInvalidProjectCopy
	}
	scopeSub := tx.Table("workspace.project_copy_job").Select("owner_scope_id").Where("id = ?", job.ID)
	var actual domain.FolderPlacement
	read := tx.Table("workspace.project_folder_placement").
		Select("org_id, actor_id, project_id, folder_id, revision").
		Where("org_id = ? AND actor_id = ? AND project_id = ? AND owner_scope_id = (?)",
			job.OrgID, job.ActorID, job.TargetProjectID, scopeSub).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&actual)
	if read.Error != nil {
		return read.Error
	}
	if read.RowsAffected != 1 || !reflect.DeepEqual(actual, target) {
		return domain.ErrInvalidProjectCopy
	}
	return nil
}
