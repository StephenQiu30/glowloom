package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// GoalSource checks the live provenance needed for a new canvas-linked goal.
type GoalSource func(context.Context, *gorm.DB, uuid.UUID, uuid.UUID, uuid.UUID, int64) (bool, error)

// WithGoalSource binds the Canvas owner in the admission transaction.
func (s *Store) WithGoalSource(read GoalSource) *Store {
	s.goalSource = read
	return s
}

func (s *Store) validateGoalSource(tx *gorm.DB, in domain.Admission) error {
	source := in.GoalContract.Source
	if source == nil {
		return nil
	}
	if s.goalSource == nil {
		return domain.ErrUnavailable
	}
	live, err := s.goalSource(tx.Statement.Context, tx, in.Scope.ProjectID, source.CanvasID, source.NodeID, source.Revision)
	if err != nil {
		return err
	}
	if !live {
		return domain.ErrNotFound
	}
	return nil
}
