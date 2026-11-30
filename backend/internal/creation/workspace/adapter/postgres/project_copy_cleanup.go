package postgres

import (
	"errors"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
)

// LockPrivateCopyCleanup keeps the target and its cleanup phase private until
// the caller finishes deciding which object locations it can retire.
func LockPrivateCopyCleanup(tx *gorm.DB, targetID, jobID uuid.UUID) (bool, error) {
	if tx == nil || tx.Statement == nil {
		return false, workspacesource.ErrProjectDependencyUnavailable
	}
	if _, ok := tx.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return false, workspacesource.ErrProjectDependencyUnavailable
	}
	var project struct{ ID uuid.UUID }
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Table("workspace.project").Select("id").
		Where("id = ? AND status = ? AND NOT is_delete", targetID, domain.ProjectStatusCopying).Take(&project).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("lock private copy target: %w", err)
	}
	var job struct{ ID uuid.UUID }
	err = tx.Clauses(clause.Locking{Strength: "UPDATE"}).Table("workspace.project_copy_job").Select("id").
		Where("id = ? AND target_project_id = ? AND stage = ? AND status <> ?", jobID, targetID, domain.ProjectCopyStageCleanup, domain.ProjectCopyStatusSucceeded).
		Take(&job).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("lock copy cleanup job: %w", err)
	}
	return true, nil
}
