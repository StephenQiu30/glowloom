package agent

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	workspacedomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// TextIndexHandler rechecks the registering editor and fences the immutable version's worker attempt.
func TextIndexHandler(db *gorm.DB) taskruntime.Handler {
	return taskruntime.WithReference(time.Minute, func(ctx context.Context, job taskruntime.Job, ref evidencepg.TextIndexRequest) error {
		if job.Kind != evidencepg.TextIndexTask || job.BusinessID != ref.BusinessID() {
			return evidence.ErrInvalid
		}
		return taskruntime.Transaction(ctx, db, func(tx *gorm.DB) error {
			_, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, identity.Principal{ID: ref.ActorID, OrgID: ref.OrgID}, ref.ProjectID, true)
			if err != nil && !errors.Is(err, workspacesource.ErrProjectNotFound) && !errors.Is(err, workspacesource.ErrScopeNotFound) && !errors.Is(err, workspacedomain.ErrProjectStateConflict) {
				return err
			}
			return mediawire.NewEvidenceTextSources(tx).IndexTextSource(ctx, ref, err == nil)
		})
	})
}
