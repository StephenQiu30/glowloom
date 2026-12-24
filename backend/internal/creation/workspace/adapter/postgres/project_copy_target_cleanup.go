package postgres

import (
	"time"

	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
)

// retireCopyTarget runs only after media byte absence and canvas cleanup are proven.
// The caller already holds both project locks. Personal classification stays in
// place as history; deleted targets are invisible and directory recycling clears it.
// Taking a library lock here would reverse admission's library-to-project order.
func retireCopyTarget(tx *gorm.DB, job domain.ProjectCopyJob, now time.Time) error {
	write := tx.Table("workspace.project").
		Where("id = ? AND org_id = ? AND status = ? AND NOT is_delete AND revision < 2147483647",
			job.TargetProjectID, job.OrgID, "copying").
		Updates(map[string]any{
			"is_delete":   true,
			"delete_time": now,
			"purge_after": now.Add(30 * 24 * time.Hour),
			"revision":    gorm.Expr("revision + 1"),
		})
	if write.Error != nil {
		return write.Error
	}
	if write.RowsAffected != 1 {
		return domain.ErrProjectCopyStateConflict
	}
	return nil
}
