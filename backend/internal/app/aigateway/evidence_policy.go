package aigateway

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// ConfigureEvidence is an offline operator command; the service role cannot publish policy.
func ConfigureEvidence(ctx context.Context, db *gorm.DB, project, actor uuid.UUID, credits int64, enabled bool) error {
	return configureEvidence(ctx, db, project, actor, credits, enabled, false)
}

// RebuildEvidence replaces an enabled index generation using the same actor and allowance.
func RebuildEvidence(ctx context.Context, db *gorm.DB, project, actor uuid.UUID) error {
	return configureEvidence(ctx, db, project, actor, 0, true, true)
}

func configureEvidence(ctx context.Context, db *gorm.DB, project, actor uuid.UUID, credits int64, enabled, rebuild bool) error {
	if project == uuid.Nil || enabled && (actor == uuid.Nil || (!rebuild && credits <= 0)) {
		return domain.ErrInvalid
	}
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "evidence/"+project.String()).Error; err != nil {
			return err
		}
		if !enabled {
			return evidencepg.DisablePolicy(tx, project)
		}
		var org uuid.UUID
		if err := tx.Raw("SELECT org_id FROM workspace.project WHERE id=? AND status='active' AND NOT is_delete", project).Row().Scan(&org); err != nil {
			return err
		}
		access, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, identity.Principal{ID: actor, OrgID: org}, project, true)
		if err != nil {
			return err
		}
		if rebuild {
			previous, err := evidencepg.ReadPolicy(tx, project)
			if err != nil {
				return err
			}
			if previous.ActorID != actor || previous.Generation == uuid.Nil {
				return domain.ErrForbidden
			}
			credits = previous.LimitCredits
			if err := evidencepg.DisablePolicy(tx, project); err != nil {
				return err
			}
		}
		if err := evidencepg.EnablePolicy(tx, project, actor, credits); err != nil {
			return err
		}
		policy, err := evidencepg.ReadPolicy(tx, project)
		if err != nil {
			return err
		}
		if policy.ReleaseID == uuid.Nil {
			return fmt.Errorf("configure an available text.embed model in project model defaults: %w", domain.ErrUnavailable)
		}
		var over bool
		if err := tx.Raw("SELECT EXISTS(SELECT 1 FROM ai.budget WHERE scope_id=? AND id=? AND held+spent>?)", access.OwnerScopeID, policy.BudgetID, credits).Row().Scan(&over); err != nil {
			return err
		}
		if over {
			return errors.New("embedding allowance is below committed credits")
		}
		if err := taskruntime.EnqueueReference(ctx, tx, evidencepg.IndexTask, policy.Generation.String(), time.Now(), project); err != nil {
			return err
		}
		return tx.Exec(`UPDATE infra.task_work SET failed_at=NULL,failures=0,next_run_at=clock_timestamp() WHERE kind=? AND business_id=? AND failed_at IS NOT NULL`, evidencepg.IndexTask, policy.Generation.String()).Error
	})
}
