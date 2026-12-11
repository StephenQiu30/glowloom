package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"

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
		facts, err = NewScopeStore(tx, s.actors).LoadScopeFacts(ctx, actor.ID, scope)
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
		if err := s.actors(tx).CheckActive(ctx, actor); err != nil {
			return err
		}
		facts.ActorAvailable = true
		lock := clause.Locking{Strength: "SHARE"}
		err := tx.Table("workspace.creation_scope").Select("id, kind, owner_user_id, team_id, physical_scope_id").
			Where("id = ?", scope).Clauses(lock).Take(&facts.Scope).Error
		if err != nil {
			return scopeFactsError("read creation scope", err)
		}
		if facts.Scope.Kind == "personal" {
			return nil
		}
		if facts.Scope.TeamID == nil {
			return workspacesource.ErrScopeNotFound
		}
		var team struct {
			Status            string
			GovernanceBlocked bool
		}
		err = tx.Table("workspace.team").Select("status, governance_blocked").
			Where("id = ?", *facts.Scope.TeamID).Clauses(lock).Take(&team).Error
		if err != nil {
			return scopeFactsError("read scope team", err)
		}
		facts.TeamStatus, facts.GovernanceBlocked = team.Status, team.GovernanceBlocked
		var member struct{ Status, Role string }
		err = tx.Table("workspace.team_member").Select("status, role").
			Where("team_id = ? AND user_id = ?", *facts.Scope.TeamID, actor).Clauses(lock).Take(&member).Error
		if err != nil {
			return scopeFactsError("read scope membership", err)
		}
		facts.MemberStatus, facts.MemberRole = member.Status, member.Role
		return nil
	})
	return facts, err
}

func scopeFactsError(operation string, err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return workspacesource.ErrScopeNotFound
	}
	return fmt.Errorf("%s: %w", operation, err)
}
