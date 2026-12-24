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
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// RequestScopeFactory binds request checks to the consumer transaction.
type RequestScopeFactory func(*gorm.DB) application.RequestScopeResolver

// NewScopedStore requires current session and scope checks for project requests.
func NewScopedStore(db *gorm.DB, scopes RequestScopeFactory, work ProjectWorkFactory, cover ProjectCoverFactory) *Store {
	return &Store{db: db, scopes: scopes, work: work, cover: cover}
}

func (s *Store) requireScope(ctx context.Context, tx *gorm.DB, actor identity.Principal, write bool) error {
	_, err := s.resolveRequestScope(ctx, tx, actor, write)
	return err
}

func (s *Store) resolveRequestScope(ctx context.Context, tx *gorm.DB, actor identity.Principal, write bool) (domain.Scope, error) {
	if s.scopes == nil {
		return domain.Scope{}, workspacesource.ErrProjectDependencyUnavailable
	}
	authority := s.scopes(tx)
	if authority == nil {
		return domain.Scope{}, workspacesource.ErrProjectDependencyUnavailable
	}
	scope, err := authority.Resolve(ctx, actor, actor.ScopeID, write)
	if err != nil {
		return domain.Scope{}, err
	}
	if scope.ID != actor.ScopeID || scope.PhysicalScopeID != actor.OrgID {
		return domain.Scope{}, workspacesource.ErrScopeNotFound
	}
	return scope, nil
}

// authorizeProject deliberately includes deleted and archived objects here: each
// lifecycle command separately decides whether that state allows its transition.
func (s *Store) authorizeProject(ctx context.Context, tx *gorm.DB, actor identity.Principal, project uuid.UUID, write bool) error {
	if err := s.requireScope(ctx, tx, actor, write); err != nil {
		return err
	}
	var present int
	query := tx.Table("workspace.project").
		Select("1").
		Where("id = ? AND org_id = ? AND owner_scope_id = ?", project, actor.OrgID, actor.ScopeID)
	// Take the strongest required lock on the first project read: acquiring a
	// shared lock here then upgrading in the command allows concurrent writers
	// to deadlock while each retains the other's shared lock.
	if write {
		query = query.Where("NOT independent_media").Clauses(clause.Locking{Strength: "UPDATE"})
	} else {
		query = query.Clauses(clause.Locking{Strength: "SHARE"})
	}
	read := query.Scan(&present)
	if read.Error != nil {
		return fmt.Errorf("authorize project scope: %w", read.Error)
	}
	if read.RowsAffected != 1 {
		return workspacesource.ErrProjectNotFound
	}
	return nil
}
