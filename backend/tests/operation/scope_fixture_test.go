package operation_test

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	operationwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/operation"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	pgbilling "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/adapter/postgres"
	billingapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	pgcatalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/postgres"
	pgoperation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/postgres"
	operationapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type operationProjectAccess struct {
	store  *pgworkspace.ProjectContentAccessStore
	worker bool
}

func (a operationProjectAccess) AuthorizeOperation(ctx context.Context, actor identityapp.Principal, project uuid.UUID, write bool) error {
	_, err := a.store.Authorize(ctx, actor, project, write)
	if a.worker && (errors.Is(err, identityapp.ErrForbidden) || errors.Is(err, workspacesource.ErrScopeNotFound) || errors.Is(err, workspacesource.ErrProjectNotFound)) {
		return operationapp.ErrExecutionAuthorityRevoked
	}
	if errors.Is(err, workspacesource.ErrScopeNotFound) || errors.Is(err, workspacesource.ErrProjectNotFound) {
		return errors.Join(operationapp.ErrPublicNotFound, err)
	}
	return err
}

func (a operationProjectAccess) AuthorizeBilling(ctx context.Context, actor identityapp.Principal, project uuid.UUID, write bool) error {
	return a.AuthorizeOperation(ctx, actor, project, write)
}

func operationProjectContentAccess(tx *gorm.DB) *pgworkspace.ProjectContentAccessStore {
	scopes := workspaceapp.NewRequestScopeAccess(pgworkspace.NewRequestScopeStore(tx, func(ownerTx *gorm.DB) workspaceapp.SessionActorAccess {
		return pgidentity.NewStore(ownerTx)
	}), time.Now)
	return pgworkspace.NewScopedProjectContentAccessStore(tx, scopes)
}

func operationRequestAccess(tx *gorm.DB) operationapp.ProjectAccess {
	return operationProjectAccess{store: operationProjectContentAccess(tx)}
}

func operationWorkerAccess(tx *gorm.DB) operationapp.ProjectAccess {
	scopes := workspaceapp.NewScopeAccess(pgworkspace.NewScopeStore(tx, func(ownerTx *gorm.DB) workspaceapp.ActorAccess {
		return pgidentity.NewStore(ownerTx)
	}))
	return operationProjectAccess{store: pgworkspace.NewWorkerProjectContentAccessStore(tx, scopes), worker: true}
}

func operationPlatformAccess(tx *gorm.DB) operationapp.PlatformAccess { return pgidentity.NewStore(tx) }

func operationStore(database *gorm.DB) *pgoperation.Store {
	store := pgoperation.NewScopedStore(database, operationRequestAccess, operationWorkerAccess, operationPlatformAccess).
		WithQuoteSourceReader(operationwire.ProvideQuoteSourceReader).
		WithQuoteCatalog(operationwire.ProvideQuoteCatalog).
		WithExecutionAvailability(fixtureExecutionAvailability)
	return operationwire.WithOperationReaders(store)
}

func operationBillingStore(database *gorm.DB) *pgbilling.Store {
	return pgbilling.NewScopedStore(database, func(tx *gorm.DB) billingapp.ProjectAccess {
		return operationProjectAccess{store: operationProjectContentAccess(tx)}
	})
}

// fixtureExecutionAvailability isolates historical transaction tests that use a
// deliberately uninstalled quote-test adapter. Real cloud fixtures always use
// the production reader; no runtime code accepts this synthetic adapter.
func fixtureExecutionAvailability(tx *gorm.DB) operationapp.ExecutionAvailability {
	return legacyQuoteExecutionReader{tx: tx}
}

type legacyQuoteExecutionReader struct{ tx *gorm.DB }

func (r legacyQuoteExecutionReader) AvailableForNewExecution(ctx context.Context, version, release uuid.UUID, mode string) (bool, error) {
	var synthetic bool
	err := r.tx.WithContext(ctx).Raw(`SELECT EXISTS(SELECT 1 FROM catalog.model_profile_version v
 JOIN catalog.model_profile m ON m.id=v.model_profile_id JOIN catalog.provider p ON p.id=m.provider_id
 WHERE v.id=? AND p.adapter_key='quote-test')`, version).Row().Scan(&synthetic)
	if err != nil || synthetic {
		return synthetic, err
	}
	return pgcatalog.NewStore(r.tx).AvailableForNewExecution(ctx, version, release, mode)
}
