package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ActorAccessFactory binds current-account checks to the content transaction.
type ActorAccessFactory func(*gorm.DB) application.ActorAccess

// ScopeStore loads durable ownership and membership facts under row locks.
type ScopeStore struct {
	db       *gorm.DB
	actors   ActorAccessFactory
	sessions SessionActorAccessFactory
}

// SessionActorAccessFactory binds request-session checks to the content transaction.
type SessionActorAccessFactory func(*gorm.DB) application.SessionActorAccess

// NewRequestScopeStore constructs RequestScopeStore with explicit caller-supplied dependencies.
func NewRequestScopeStore(db *gorm.DB, sessions SessionActorAccessFactory) *ScopeStore {
	return &ScopeStore{db: db, sessions: sessions, actors: func(tx *gorm.DB) application.ActorAccess { return sessions(tx) }}
}

// LoadRequestScopeFacts retains session and scope locks until the outer transaction ends.
func (s *ScopeStore) LoadRequestScopeFacts(ctx context.Context, actor identity.Principal, scope uuid.UUID, clock func() time.Time) (application.ScopeFacts, error) {
	var facts application.ScopeFacts
	if s.sessions == nil {
		return facts, workspacesource.ErrScopeNotFound
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.sessions(tx).CheckSession(ctx, actor, clock); err != nil {
			return err
		}
		var err error
		facts, err = s.lockScopeFacts(ctx, tx, actor.ID, scope)
		return err
	})
	return facts, err
}

// NewScopeStore constructs ScopeStore with explicit caller-supplied dependencies.
func NewScopeStore(db *gorm.DB, actors ActorAccessFactory) *ScopeStore {
	return &ScopeStore{db: db, actors: actors}
}

// LoadScopeFacts retains share locks until the caller's outer content transaction
// completes when constructed with its transaction handle.
func (s *ScopeStore) LoadScopeFacts(ctx context.Context, actor, scope uuid.UUID) (application.ScopeFacts, error) {
	var facts application.ScopeFacts
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		facts, err = s.lockScopeFacts(ctx, tx, actor, scope)
		return err
	})
	return facts, err
}

func (s *ScopeStore) lockScopeFacts(ctx context.Context, tx *gorm.DB, actor, scope uuid.UUID) (application.ScopeFacts, error) {
	var facts application.ScopeFacts
	if err := s.actors(tx).CheckActive(ctx, actor); err != nil {
		return facts, err
	}
	// Each locked row supplies the key of the next lookup. Retain the
	// scope → team → membership lock order.
	var scopeRow domain.Scope
	read := tx.Table("workspace.creation_scope").
		Select("id, kind, owner_user_id, team_id, physical_scope_id").
		Where("id = ?", scope).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&scopeRow)
	if read.Error != nil {
		return facts, fmt.Errorf("lock creation scope: %w", read.Error)
	}
	if read.RowsAffected != 1 {
		return facts, workspacesource.ErrScopeNotFound
	}
	facts = application.ScopeFacts{Scope: scopeRow, ActorAvailable: true}
	if scopeRow.Kind == "personal" {
		return facts, nil
	}
	if scopeRow.TeamID == nil {
		return application.ScopeFacts{}, workspacesource.ErrScopeNotFound
	}
	var teamRow struct {
		Status            string
		GovernanceBlocked bool
	}
	teamRead := tx.Table("workspace.team").
		Select("status, governance_blocked").
		Where("id = ?", *scopeRow.TeamID).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&teamRow)
	if teamRead.Error != nil {
		return application.ScopeFacts{}, fmt.Errorf("lock creation team: %w", teamRead.Error)
	}
	if teamRead.RowsAffected != 1 {
		return application.ScopeFacts{}, workspacesource.ErrScopeNotFound
	}
	var memberRow struct {
		Status string
		Role   string
	}
	memberRead := tx.Table("workspace.team_member").
		Select("status, role").
		Where("team_id = ? AND user_id = ?", *scopeRow.TeamID, actor).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&memberRow)
	if memberRead.Error != nil {
		return application.ScopeFacts{}, fmt.Errorf("lock creation membership: %w", memberRead.Error)
	}
	if memberRead.RowsAffected != 1 {
		return application.ScopeFacts{}, workspacesource.ErrScopeNotFound
	}
	facts.TeamStatus = teamRow.Status
	facts.GovernanceBlocked = teamRow.GovernanceBlocked
	facts.MemberStatus = memberRow.Status
	facts.MemberRole = memberRow.Role
	return facts, nil
}
