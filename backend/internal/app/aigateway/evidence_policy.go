package aigateway

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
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
		if err := evidencepg.LockPolicyChange(ctx, tx, project); err != nil {
			return err
		}
		if !enabled {
			return evidencepg.DisablePolicy(tx, project)
		}
		org, err := pgworkspace.ReadActiveProjectOrg(ctx, tx, project)
		if err != nil {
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
		over, err := pggateway.BudgetExceedsAllowance(ctx, tx, access.OwnerScopeID, policy.BudgetID, credits)
		if err != nil {
			return err
		}
		if over {
			return errors.New("embedding allowance is below committed credits")
		}
		if policy.IndexWriter == evidencepg.WriterLexical {
			return nil // Re-enabling policy does not silently undo a rollback.
		}
		return enqueueAgentEvidence(ctx, tx, policy)
	})
}
