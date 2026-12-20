package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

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
	// scope → team → membership lock order in one database round trip.
	var row struct {
		domain.Scope                         `gorm:"embedded"`
		TeamStatus, MemberStatus, MemberRole string
		GovernanceBlocked                    bool
	}
	read := tx.Raw(`WITH selected AS MATERIALIZED (
 SELECT id,kind,owner_user_id,team_id,physical_scope_id FROM workspace.creation_scope WHERE id=? FOR SHARE
), locked_team AS MATERIALIZED (
 SELECT t.id,t.status,t.governance_blocked FROM selected s
 JOIN workspace.team t ON t.id=s.team_id WHERE s.kind='team' FOR SHARE OF t
), membership AS MATERIALIZED (
 SELECT m.team_id,m.status,m.role FROM locked_team t
 JOIN workspace.team_member m ON m.team_id=t.id AND m.user_id=? FOR SHARE OF m
)
SELECT s.*,t.status AS team_status,t.governance_blocked,m.status AS member_status,m.role AS member_role
FROM selected s LEFT JOIN locked_team t ON t.id=s.team_id LEFT JOIN membership m ON m.team_id=t.id
WHERE s.kind='personal' OR m.team_id IS NOT NULL`, scope, actor).Scan(&row)
	if read.Error != nil {
		return facts, fmt.Errorf("lock creation scope and membership: %w", read.Error)
	}
	if read.RowsAffected != 1 {
		return facts, workspacesource.ErrScopeNotFound
	}
	return application.ScopeFacts{
		Scope: row.Scope, ActorAvailable: true,
		TeamStatus: row.TeamStatus, GovernanceBlocked: row.GovernanceBlocked,
		MemberStatus: row.MemberStatus, MemberRole: row.MemberRole,
	}, nil
}
