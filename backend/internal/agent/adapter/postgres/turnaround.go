package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// TurnaroundValidator checks the confirmed appearance under the admission transaction.
type TurnaroundValidator func(context.Context, *gorm.DB, domain.Scope, app.TurnaroundTarget) error

// WithTurnaroundValidator binds the owner of character versions.
func (s *Store) WithTurnaroundValidator(check TurnaroundValidator) *Store {
	s.turnaround = check
	return s
}

func (s *Store) checkTurnaround(tx *gorm.DB, in domain.Admission) error {
	pin, err := app.TurnaroundsFromSelection(in.ModelSelection)
	if err != nil || pin == nil {
		return err
	}
	if s.turnaround == nil {
		return domain.ErrUnavailable
	}
	for _, item := range pin {
		if err := s.turnaround(tx.Statement.Context, tx, in.Scope, item); err != nil {
			return err
		}
	}
	return nil
}

// Closed tool set also applies to subordinate turns. A replay with the same
// call identity is resolved by the ledger before these checks run.
func restrictTurnaround(tx *gorm.DB, a domain.Authority, name string) error {
	pin, err := app.TurnaroundsFromSelection(a.ModelSelection)
	if err != nil || pin == nil {
		return err
	}
	quote, propose, confirm := "operation_quote", "operation_propose", "operation_confirm"
	if len(pin) > 1 {
		quote, propose, confirm = "operation_batch_quote", "operation_batch_propose", "operation_batch_confirm"
	}
	switch name {
	case "operation_batch_item":
		// The batch owner records its cost bindings inside the confirmation
		// transaction. This internal receipt is never offered as an MCP tool.
		if len(pin) > 1 {
			return nil
		}
		return domain.ErrBlocked
	case "catalog_models", "operation_task", propose, confirm:
		return nil
	case quote:
		var n int64
		if err := tx.Table("agent_business.call_receipt").Where("root_run_id=? AND name=? AND status='completed'", a.RootRunID, quote).Count(&n).Error; err != nil {
			return err
		}
		if n != 0 {
			return domain.ErrConflict
		}
		return nil
	default:
		return domain.ErrBlocked
	}
}

// ReadTurnarounds returns the optional appearance pinned by this run.
func ReadTurnarounds(ctx context.Context, db *gorm.DB, run uuid.UUID) ([]app.TurnaroundTarget, error) {
	var raw []byte
	err := db.WithContext(ctx).Table("agent_business.run_authorization").Select("model_selection->'character_turnaround'").Where("root_run_id = ?", run).Row().Scan(&raw)
	if err != nil {
		return nil, err
	}
	return app.ReadTurnarounds(raw)
}

// TurnaroundApproval reads the original ordered decision and confirmation.
// Out-of-order delivery and adoption cannot change this association.
func TurnaroundApproval(ctx context.Context, db *gorm.DB, run uuid.UUID) (ConfirmedGeneration, error) {
	var row ConfirmedGeneration
	q := db.WithContext(ctx).
		Table("agent_business.run_authorization AS a").
		Select("a.root_run_id AS run_id, p.body->'candidate' AS candidate, c.result AS confirmation").
		Joins("JOIN agent_business.call_receipt c ON c.root_run_id = a.root_run_id AND c.submission_id = a.submission_id AND c.kind = 'tool' AND c.name IN ('operation_confirm','operation_batch_confirm') AND c.status = 'completed'").
		Joins("JOIN agent_business.proposal p ON p.root_run_id = a.root_run_id AND p.proposal_id = a.current_proposal_id").
		Where("a.root_run_id = ?", run).
		Where("EXISTS (SELECT 1 FROM agent_business.control_decision d WHERE d.root_run_id = p.root_run_id AND d.action = 'approve' AND d.body->>'proposal_id' = p.proposal_id::text AND d.body->>'candidate_hash' = p.candidate_hash)").
		Scan(&row)
	return row, q.Error
}
