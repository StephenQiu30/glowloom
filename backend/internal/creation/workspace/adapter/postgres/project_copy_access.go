package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ProjectCopyAccessStore retains the coordinator's locks in the owner's transaction.
type ProjectCopyAccessStore struct {
	tx        *gorm.DB
	requests  RequestScopeFactory
	workers   WorkerScopeFactory
	authority application.ProjectCopyAuthority
}

// NewProjectCopyAccessStore binds each own transaction to one trusted admission/attempt.
func NewProjectCopyAccessStore(tx *gorm.DB, authority application.ProjectCopyAuthority) *ProjectCopyAccessStore {
	return &ProjectCopyAccessStore{tx: tx, authority: authority}
}

// Authorize requires current workspace authority for the exact private copy scope.
func (s *ProjectCopyAccessStore) Authorize(ctx context.Context, actor identityapp.Principal, binding application.ProjectCopyBinding, _ bool) error {
	if s == nil || s.tx == nil || s.tx.Statement == nil {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	if _, transaction := s.tx.Statement.ConnPool.(gorm.TxCommitter); !transaction {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	a := s.authority
	if binding != a.Binding || binding.JobID == uuid.Nil || binding.OrgID != actor.OrgID || a.ActorID != actor.ID || binding.SourceProjectID == uuid.Nil || binding.TargetProjectID == uuid.Nil || binding.SourceProjectID == binding.TargetProjectID || a.SourceRevision < 1 {
		return domain.ErrInvalidProjectCopy
	}
	tx := s.tx.WithContext(ctx)
	scope := actor.ScopeID
	if a.Phase == "freeze" {
		if err := (&Store{scopes: s.requests}).requireScope(ctx, tx, actor, true); err != nil {
			return err
		}
	} else {
		copyStore := &ProjectCopyStore{requests: s.requests, workers: s.workers}
		if _, err := copyStore.authorizedCopy(ctx, tx, actor, binding.JobID, true, true); err != nil {
			return err
		}
		var row struct{ OwnerScopeID uuid.UUID }
		if err := tx.Table("workspace.project_copy_job").Select("owner_scope_id").Where("id = ?", binding.JobID).Scan(&row).Error; err != nil {
			return err
		}
		scope = row.OwnerScopeID
	}
	var projects []struct {
		ID       uuid.UUID
		Revision int64
		Status   string
		IsDelete bool
	}
	read := tx.Table("workspace.project").
		Select("id, revision, status, is_delete").
		Where("org_id = ? AND owner_scope_id = ? AND id IN ?", binding.OrgID, scope, []uuid.UUID{binding.SourceProjectID, binding.TargetProjectID}).
		Order("id").
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&projects)
	if read.Error != nil {
		return fmt.Errorf("lock copying project scope: %w", read.Error)
	}
	if len(projects) != 2 {
		return workspacesource.ErrProjectNotFound
	}
	for _, project := range projects {
		if project.IsDelete || project.ID == binding.TargetProjectID && project.Status != "copying" || project.ID == binding.SourceProjectID && project.Status != "active" && project.Status != "archived" {
			return domain.ErrProjectCopyStateConflict
		}
		if a.Phase == "freeze" && project.ID == binding.SourceProjectID && project.Revision != a.SourceRevision {
			return domain.ErrProjectRevisionConflict
		}
	}
	if a.Phase == "freeze" {
		if a.WorkerID != uuid.Nil {
			return domain.ErrProjectCopyWorkerConflict
		}
		return nil
	}
	if a.WorkerID == uuid.Nil {
		return domain.ErrProjectCopyWorkerConflict
	}
	job, err := readCopyJob(tx, actor, binding.JobID, true)
	if err != nil {
		return err
	}
	if job.OrgID != binding.OrgID || job.ExecutionActor() != a.ActorID || job.SourceProjectID != binding.SourceProjectID || job.TargetProjectID != binding.TargetProjectID || job.SourceRevision != a.SourceRevision {
		return domain.ErrInvalidProjectCopy
	}
	if job.WorkerID != a.WorkerID {
		return domain.ErrProjectCopyWorkerConflict
	}
	switch a.Phase {
	case "bible_transfer":
		if job.Status == "running" && !job.CancellationRequested && job.Stage == "bible" && job.Manifest.Bible != nil {
			return nil
		}
	case "bible_register":
		if job.Status == "running" && !job.CancellationRequested && (job.Stage == "bible" || job.Stage == "finalizing") && job.Manifest.Bible != nil {
			return nil
		}
	case "bible_verify":
		if job.Status == "running" && !job.CancellationRequested && job.Stage == "finalizing" && job.Manifest.Bible != nil && job.BibleReceipt != nil {
			return nil
		}
	case "transfer":
		if job.Status == "running" && !job.CancellationRequested && job.Stage == "script" {
			return nil
		}
	case "register":
		if job.Status == "running" && !job.CancellationRequested && (job.Stage == "script" || job.Stage == "finalizing") {
			return nil
		}
	case "cleanup":
		if job.Status == "cancel_requested" && job.CancellationRequested && job.Stage == "cleanup" {
			return nil
		}
	default:
		return domain.ErrInvalidProjectCopy
	}
	return domain.ErrProjectCopyStateConflict
}
