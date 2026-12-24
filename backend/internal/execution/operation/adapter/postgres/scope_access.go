package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	pgbilling "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/adapter/postgres"
	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ProjectAccessFactory binds authorization to the operation transaction.
type ProjectAccessFactory func(*gorm.DB) application.ProjectAccess

// NewScopedStore injects independent request and worker authority.
func NewScopedStore(db *gorm.DB, request, worker ProjectAccessFactory, platform ...PlatformAccessFactory) *Store {
	s := &Store{db: db, requestAccess: request, workerAccess: worker}
	if len(platform) == 1 {
		s.platformAccess = platform[0]
	}
	return s
}

func (s *Store) withDB(db *gorm.DB) *Store { bound := *s; bound.db = db; return &bound }

func (s *Store) requireProject(tx *gorm.DB, actor identity.Principal, project uuid.UUID, write bool) error {
	if s.requestAccess == nil || s.requestAccess(tx) == nil {
		return identity.ErrForbidden
	}
	return s.requestAccess(tx).AuthorizeOperation(tx.Statement.Context, actor, project, write)
}

// WithLocalWorkerAuthority returns a copy bound to an Execution-local admitted
// effect guard. The callback must perform only local checks in the supplied Tx.
func (s *Store) WithLocalWorkerAuthority(guard func(context.Context, *gorm.DB, uuid.UUID, bool) error) *Store {
	bound := *s
	bound.localWorkerAuthority = guard
	return &bound
}

func (s *Store) requireWorker(tx *gorm.DB, operation uuid.UUID, write bool) error {
	if s.localWorkerAuthority != nil {
		return s.localWorkerAuthority(tx.Statement.Context, tx, operation, write)
	}
	if s.workerAccess == nil || s.workerAccess(tx) == nil {
		return identity.ErrForbidden
	}
	var row struct {
		ActorID          *uuid.UUID
		ProjectID, OrgID uuid.UUID
	}
	r := tx.Table("operation.operation o").
		Select("o.confirmed_by AS actor_id, o.project_id, p.org_id").
		Joins("JOIN workspace.project p ON p.id = o.project_id").
		Where("o.id = ? AND NOT o.is_delete", operation).
		Scan(&row)
	if r.Error != nil {
		return fmt.Errorf("read execution actor: %w", r.Error)
	}
	if r.RowsAffected != 1 || row.ActorID == nil || *row.ActorID == uuid.Nil {
		return application.ErrExecutionAuthorityRevoked
	}
	actor := identity.Principal{ID: *row.ActorID, OrgID: row.OrgID}
	if err := s.workerAccess(tx).AuthorizeOperation(tx.Statement.Context, actor, row.ProjectID, write); err != nil {
		if errors.Is(err, identity.ErrForbidden) {
			return application.ErrExecutionAuthorityRevoked
		}
		return err
	}
	var present int
	r = tx.Table("operation.operation").
		Select("1").
		Where("id = ? AND project_id = ? AND confirmed_by = ? AND NOT is_delete", operation, row.ProjectID, *row.ActorID).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&present)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return application.ErrExecutionAuthorityRevoked
	}
	return nil
}

// AuthorizeWorker rechecks the durable confirming account before external execution.
func (s *Store) AuthorizeWorker(ctx context.Context, operation uuid.UUID, write bool) error {
	if s == nil || s.db == nil {
		return ErrUnavailable
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error { return s.requireWorker(tx, operation, write) })
}

type billingAccess struct {
	store *Store
	tx    *gorm.DB
}

func (a billingAccess) AuthorizeBilling(ctx context.Context, actor identity.Principal, project uuid.UUID, write bool) error {
	return a.store.requireProject(a.tx.WithContext(ctx), actor, project, write)
}
func (s *Store) billingStore(tx *gorm.DB) *pgbilling.Store {
	return pgbilling.NewScopedStore(tx, func(db *gorm.DB) billing.ProjectAccess { return billingAccess{s, db} }).WithCreditOperationSaga(s.creditOperationSagaEnabled)
}

func (s *Store) requireBatchWorker(tx *gorm.DB, batch uuid.UUID, write bool) error {
	var rows []struct{ ID uuid.UUID }
	if err := tx.Table("operation.operation").
		Select("id").
		Where("batch_id = ? AND status NOT IN ? AND NOT is_delete", batch, []string{"quoted", "expired"}).
		Order("id").
		Scan(&rows).Error; err != nil {
		return err
	}
	if len(rows) == 0 {
		return application.ErrExecutionAuthorityRevoked
	}
	for _, row := range rows {
		if err := s.requireWorker(tx, row.ID, write); err != nil {
			return err
		}
	}
	return nil
}

// PlatformAccessFactory binds privileged commands to the caller transaction.
type PlatformAccessFactory func(*gorm.DB) application.PlatformAccess

func (s *Store) requirePlatform(tx *gorm.DB, actor identity.Principal) error {
	if s.platformAccess == nil || s.platformAccess(tx) == nil {
		return identity.ErrForbidden
	}
	return s.platformAccess(tx).CheckPlatformSession(tx.Statement.Context, actor, time.Now)
}

func (s *Store) lockTrialAdmin(ctx context.Context, tx *gorm.DB, actorID uuid.UUID) (bool, error) {
	if s.platformAccess != nil {
		if access := s.platformAccess(tx); access != nil {
			return access.LockActivePlatformAdmin(ctx, actorID)
		}
	}
	return false, nil
}

// AuthorizeBatchWorker rechecks every durable confirmer before starting a batch.
func (s *Store) AuthorizeBatchWorker(ctx context.Context, batch uuid.UUID) error {
	if s == nil || s.db == nil {
		return ErrUnavailable
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error { return s.requireBatchWorker(tx, batch, true) })
}
