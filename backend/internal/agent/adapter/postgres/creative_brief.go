package postgres

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// BriefValidator checks whether this actor may use a pinned project brief.
type BriefValidator func(context.Context, *gorm.DB, domain.Scope, uuid.UUID) error

// WithCreativeBrief sets the authority for product brief access.
func (s *Store) WithCreativeBrief(check BriefValidator) *Store {
	s.brief = check
	return s
}

func (s *Store) validateCreativeBrief(tx *gorm.DB, in domain.Admission) error {
	var selection struct {
		ID *uuid.UUID `json:"creative_brief_id"`
	}
	if len(in.ModelSelection) == 0 {
		return nil
	}
	if json.Unmarshal(in.ModelSelection, &selection) != nil {
		return domain.ErrInvalid
	}
	if selection.ID == nil {
		return nil
	}
	if *selection.ID == uuid.Nil {
		return domain.ErrInvalid
	}
	if s.brief == nil {
		return domain.ErrUnavailable
	}
	return s.brief(tx.Statement.Context, tx, in.Scope, *selection.ID)
}

// CreativeBrief returns the pin and whether the hosted reader previously
// resolved that exact version in this run. The model never supplies an ID.
func CreativeBrief(tx *gorm.DB, run uuid.UUID, reader string) (*uuid.UUID, bool, error) {
	var row struct {
		ID   *uuid.UUID
		Read bool
	}
	q := tx.Table("agent_business.run_authorization AS a").
		Select(`a.model_selection->>'creative_brief_id' AS id,
  EXISTS(SELECT 1 FROM agent_business.call_receipt c WHERE c.root_run_id = a.root_run_id
    AND c.name = ? AND c.status = 'completed' AND c.result->>'id' = a.model_selection->>'creative_brief_id') AS read`, reader).
		Where("a.root_run_id = ?", run).
		Scan(&row)
	if q.Error != nil {
		return nil, false, fmt.Errorf("read creative brief source: %w", q.Error)
	}
	if q.RowsAffected != 1 {
		return nil, false, domain.ErrNotFound
	}
	return row.ID, row.Read, nil
}
