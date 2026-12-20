package postgres

import (
	"context"
	"encoding/json"

	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// FlowSourceValidator checks the live canvas version before a new workflow begins.
type FlowSourceValidator func(context.Context, *gorm.DB, domain.Scope, app.FlowSource) error

// WithFlowSource sets the canvas owner used for workflow admission.
func (s *Store) WithFlowSource(verify FlowSourceValidator) *Store {
	s.flowSource = verify
	return s
}

func (s *Store) validateFlowSource(tx *gorm.DB, in domain.Admission) error {
	var model struct {
		Source *app.FlowSource `json:"flow_source"`
	}
	if json.Unmarshal(in.ModelSelection, &model) != nil {
		return domain.ErrInvalid
	}
	if model.Source == nil {
		return nil
	}
	if s.flowSource == nil {
		return domain.ErrUnavailable
	}
	if in.Scope.CanvasID == nil || model.Source.CanvasID != *in.Scope.CanvasID {
		return domain.ErrInvalid
	}
	return s.flowSource(tx.Statement.Context, tx, in.Scope, *model.Source)
}
