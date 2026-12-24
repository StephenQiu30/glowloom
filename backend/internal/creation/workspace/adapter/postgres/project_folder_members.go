package postgres

import (
	"context"
	"fmt"
	"math"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func readPlacement(tx *gorm.DB, actor identityapp.Principal, project uuid.UUID) (domain.FolderPlacement, error) {
	out := domain.FolderPlacement{OrgID: actor.OrgID, ActorID: actor.ID, ProjectID: project}
	read := tx.Table("workspace.project_folder_placement").
		Select("org_id, actor_id, project_id, folder_id, revision").
		Where("actor_id = ? AND org_id = ? AND project_id = ? AND owner_scope_id = ?",
			actor.ID, actor.OrgID, project, actor.ScopeID).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&out)
	if read.Error != nil {
		return domain.FolderPlacement{}, fmt.Errorf("read project library assignment: %w", read.Error)
	}
	return out, out.Validate()
}

func bumpFolder(tx *gorm.DB, actor identityapp.Principal, id uuid.UUID, now time.Time) error {
	write := tx.Table("workspace.project_folder").
		Where("id = ? AND org_id = ? AND actor_id = ? AND owner_scope_id = ? AND NOT is_delete AND revision < ?",
			id, actor.OrgID, actor.ID, actor.ScopeID, math.MaxInt32).
		Updates(map[string]any{
			"revision":    gorm.Expr("revision + 1"),
			"update_time": now,
		})
	if write.Error != nil {
		return write.Error
	}
	if write.RowsAffected != 1 {
		return domain.ErrProjectFolderRevisionConflict
	}
	return nil
}

func (s *FolderStore) moveProjectFolder(ctx context.Context, tx *gorm.DB, actor identityapp.Principal, in application.FolderChangeInput, now time.Time) (application.FolderChangeResult, error) {
	var target *domain.ProjectFolder
	if in.FolderID != uuid.Nil {
		f, err := readFolder(tx, actor, in.FolderID, false)
		if err != nil {
			return application.FolderChangeResult{}, err
		}
		if f.Revision != in.ExpectedRevision {
			return application.FolderChangeResult{}, domain.ErrProjectFolderRevisionConflict
		}
		target = &f
	}
	if err := (&Store{scopes: s.scopes}).authorizeProject(ctx, tx, actor, in.ProjectID, true); err != nil {
		return application.FolderChangeResult{}, err
	}
	project, err := readLifecycleProject(tx, actor.OrgID, in.ProjectID, true)
	if err != nil {
		return application.FolderChangeResult{}, err
	}
	if project.Project.IsDelete {
		return application.FolderChangeResult{}, workspacesource.ErrProjectNotFound
	}
	if err := project.Project.CanWrite(); err != nil {
		return application.FolderChangeResult{}, err
	}
	if project.Project.Revision != in.ExpectedProjectRevision {
		return application.FolderChangeResult{}, domain.ErrProjectRevisionConflict
	}
	before, err := readPlacement(tx, actor, in.ProjectID)
	if err != nil {
		return application.FolderChangeResult{}, err
	}
	if before.Revision != in.ExpectedPlacementRevision {
		return application.FolderChangeResult{}, domain.ErrProjectFolderRevisionConflict
	}
	if before.FolderID == nil && in.FolderID == uuid.Nil || before.FolderID != nil && *before.FolderID == in.FolderID {
		return application.FolderChangeResult{Folder: target, Placement: &before}, nil
	}
	if before.FolderID != nil {
		if err := bumpFolder(tx, actor, *before.FolderID, now); err != nil {
			return application.FolderChangeResult{}, err
		}
	}
	var folderID *uuid.UUID
	if target != nil {
		if err := bumpFolder(tx, actor, target.ID, now); err != nil {
			return application.FolderChangeResult{}, err
		}
		target.Revision++
		target.UpdateTime = now
		id := target.ID
		folderID = &id
	}
	after := before
	after.Revision++
	after.FolderID = folderID
	write := tx.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "actor_id"}, {Name: "project_id"}},
		DoUpdates: clause.Assignments(map[string]any{
			"folder_id":   gorm.Expr("excluded.folder_id"),
			"revision":    gorm.Expr("excluded.revision"),
			"update_time": gorm.Expr("excluded.update_time"),
		}),
		Where: clause.Where{Exprs: []clause.Expression{
			clause.Expr{
				SQL:  "workspace.project_folder_placement.owner_scope_id = excluded.owner_scope_id AND workspace.project_folder_placement.org_id = ? AND workspace.project_folder_placement.revision = ?",
				Vars: []any{actor.OrgID, before.Revision},
			},
		}},
	}).Create(&projectFolderPlacementRecord{
		OrgID:        actor.OrgID,
		OwnerScopeID: actor.ScopeID,
		ActorID:      actor.ID,
		ProjectID:    in.ProjectID,
		FolderID:     folderID,
		Revision:     after.Revision,
		CreateTime:   now,
		UpdateTime:   now,
	})
	if write.Error != nil {
		return application.FolderChangeResult{}, write.Error
	}
	if write.RowsAffected != 1 {
		return application.FolderChangeResult{}, domain.ErrProjectFolderRevisionConflict
	}
	return application.FolderChangeResult{Folder: target, Placement: &after}, nil
}

func (s *FolderStore) recycleFolder(ctx context.Context, tx *gorm.DB, actor identityapp.Principal, in application.FolderChangeInput, now time.Time) (application.FolderChangeResult, error) {
	f, err := readFolder(tx, actor, in.FolderID, false)
	if err != nil {
		return application.FolderChangeResult{}, err
	}
	if f.Revision != in.ExpectedRevision {
		return application.FolderChangeResult{}, domain.ErrProjectFolderRevisionConflict
	}
	if s.work == nil {
		return application.FolderChangeResult{}, workspacesource.ErrProjectDependencyUnavailable
	}
	guard := s.work(tx)
	if guard == nil {
		return application.FolderChangeResult{}, workspacesource.ErrProjectDependencyUnavailable
	}
	// Lock even already-deleted members so concurrent Restore cannot slip into
	// an unobserved gap between the membership query and the lifecycle update.
	var ids []uuid.UUID
	if err := tx.Table("workspace.project p").
		Select("p.id").
		Joins("JOIN workspace.project_folder_placement m ON m.project_id = p.id AND m.org_id = p.org_id").
		Where("m.org_id = ? AND m.actor_id = ? AND m.folder_id = ? AND m.owner_scope_id = ? AND p.owner_scope_id = ?",
			actor.OrgID, actor.ID, f.ID, actor.ScopeID, actor.ScopeID).
		Order("p.id").
		Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "p"}}).
		Scan(&ids).Error; err != nil {
		return application.FolderChangeResult{}, fmt.Errorf("lock complete directory membership: %w", err)
	}
	out := application.FolderChangeResult{RecycledProjectIDs: []uuid.UUID{}}
	for _, id := range ids {
		before, err := readLifecycleProject(tx, actor.OrgID, id, true)
		if err != nil {
			return application.FolderChangeResult{}, err
		}
		blocked, err := guard.HasInflightWork(ctx, actor, id)
		if err != nil {
			return application.FolderChangeResult{}, fmt.Errorf("read directory member work: %w", err)
		}
		if blocked {
			return application.FolderChangeResult{}, domain.ErrProjectHasInflightOperations
		}
		if before.Project.IsDelete {
			continue
		}
		change := application.ProjectChangeInput{Action: "delete", IdempotencyKey: in.IdempotencyKey, Patch: application.UpdateProjectInput{ProjectID: id, ExpectedRevision: before.Project.Revision, RequestID: in.RequestID}}
		after, events, err := application.PrepareProjectChange(actor, change, before.Project, now, false)
		if err != nil {
			return application.FolderChangeResult{}, err
		}
		write := tx.Table("workspace.project").
			Where("id = ? AND org_id = ? AND revision = ? AND NOT is_delete", id, actor.OrgID, before.Project.Revision).
			Updates(map[string]any{
				"is_delete":   after.IsDelete,
				"delete_time": after.DeleteTime,
				"purge_after": after.PurgeAfter,
				"revision":    after.Revision,
			})
		if write.Error != nil {
			return application.FolderChangeResult{}, write.Error
		}
		if write.RowsAffected != 1 {
			return application.FolderChangeResult{}, domain.ErrProjectRevisionConflict
		}
		for _, event := range events {
			if err := insertOutboxEvent(tx, event.ID, event.Topic, event.PartitionKey, event.Payload).Error; err != nil {
				return application.FolderChangeResult{}, err
			}
		}
		out.RecycledProjectIDs = append(out.RecycledProjectIDs, id)
	}
	if err := tx.Table("workspace.project_folder_placement").
		Where("org_id = ? AND actor_id = ? AND folder_id = ? AND owner_scope_id = ?",
			actor.OrgID, actor.ID, f.ID, actor.ScopeID).
		Updates(map[string]any{
			"folder_id":   nil,
			"revision":    gorm.Expr("revision + 1"),
			"update_time": now,
		}).Error; err != nil {
		return application.FolderChangeResult{}, err
	}
	f.IsDelete = true
	f.DeleteTime = &now
	f.Revision++
	f.UpdateTime = now
	write := tx.Table("workspace.project_folder").
		Where("id = ? AND org_id = ? AND actor_id = ? AND owner_scope_id = ? AND revision = ? AND NOT is_delete",
			f.ID, actor.OrgID, actor.ID, actor.ScopeID, in.ExpectedRevision).
		Updates(map[string]any{
			"is_delete":   true,
			"delete_time": now,
			"revision":    f.Revision,
			"update_time": now,
		})
	if write.Error != nil {
		return application.FolderChangeResult{}, write.Error
	}
	if write.RowsAffected != 1 {
		return application.FolderChangeResult{}, domain.ErrProjectFolderRevisionConflict
	}
	out.Folder = &f
	return out, nil
}
