package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// CorrectionProof rechecks the operator's recent password authentication in the same transaction.
type CorrectionProof func(context.Context, *gorm.DB, identity.Principal) error

type settlementEvidence struct {
	domain.CreditSettlement
	ProjectID, RunID, CommandID *uuid.UUID
	ChargedProject, ChargedRun  bool
}

func readCreditSettlement(tx *gorm.DB, id uuid.UUID) (settlementEvidence, error) {
	var row settlementEvidence
	r := tx.Table("ai.money_event AS e").
		Select(`r.id AS request_id, e.id AS settlement_id, e.scope_id, s.kind AS payer, e.actor_id,
			COALESCE(NULLIF(t.name, ''), NULLIF(u.display_name, ''), s.id::text) AS label,
			e.spent_delta AS credits, e.created_at AS settled_at, r.project_id, r.run_id,
			COALESCE(e.charged_project, false) AS charged_project, COALESCE(e.charged_run, false) AS charged_run,
			(c.request_id IS NULL AND (r.project_id IS NULL OR e.charged_project IS NOT NULL)
				AND (r.run_id IS NULL OR e.charged_run IS NOT NULL)) AS can_correct,
			c.event_id AS correction_id, c.operator_id, c.command_id, c.reason, reversal.created_at AS corrected_at`).
		Joins("JOIN ai.request r ON r.id = e.request_id AND r.actor_id = e.actor_id AND r.scope_id = e.scope_id").
		Joins("JOIN ai.hold h ON h.request_id = r.id AND h.closed").
		Joins("JOIN workspace.creation_scope s ON s.id = e.scope_id").
		Joins("LEFT JOIN workspace.team t ON t.id = s.team_id").
		Joins(`LEFT JOIN identity."user" u ON u.id = s.owner_user_id`).
		Joins("LEFT JOIN ai.credit_correction c ON c.request_id = r.id").
		Joins("LEFT JOIN ai.money_event reversal ON reversal.id = c.event_id").
		Where("e.kind = ? AND e.spent_delta > 0 AND r.state = ? AND (e.id = ? OR e.request_id = ?)", "settle", "settled", id, id).
		Scan(&row)
	if r.Error != nil {
		return settlementEvidence{}, r.Error
	}
	if r.RowsAffected != 1 {
		return settlementEvidence{}, domain.ErrSettlementMissing
	}
	return row, nil
}

// CreditSettlement looks up a task ID or an original settlement ID, after platform authorization.
func (s *Store) CreditSettlement(ctx context.Context, id uuid.UUID) (domain.CreditSettlement, error) {
	var out domain.CreditSettlement
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		e, err := readCreditSettlement(tx, id)
		out = e.CreditSettlement
		return err
	})
	return out, err
}

// CorrectCredits restores exactly one original sale. It does not change the upstream invoice,
// delivery outcome, original charge, membership, pauses or user-defined limits.
func (s *Store) CorrectCredits(ctx context.Context, request, command uuid.UUID, in domain.CreditCorrectionRequest, proof CorrectionProof) (domain.CreditSettlement, error) {
	var out domain.CreditSettlement
	in, err := in.Normalize()
	if err != nil || request == uuid.Nil || command == uuid.Nil {
		return out, domain.ErrInvalid
	}
	if proof == nil {
		return out, domain.ErrForbidden
	}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if err := proof(ctx, tx, s.actor); err != nil {
			return err
		}
		var original struct{ ScopeID uuid.UUID }
		r := tx.Table("ai.money_event").
			Select("scope_id").
			Where("id = ? AND request_id = ? AND kind = ?", in.SettlementID, request, "settle").
			Scan(&original)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrSettlementMissing
		}
		scope := original.ScopeID
		var balance walletBalance
		if err := lockWallet(tx, scope, &balance); err != nil {
			return err
		}
		e, err := readCreditSettlement(tx, request)
		if err != nil {
			return err
		}
		if e.SettlementID != in.SettlementID || e.ScopeID != scope {
			return domain.ErrCorrectionConflict
		}
		if e.CorrectionID != nil {
			if e.OperatorID == nil || *e.OperatorID != s.actor.ID || e.CommandID == nil || *e.CommandID != command || e.Reason != in.Reason {
				return domain.ErrCorrectionConflict
			}
			out = e.CreditSettlement
			return nil
		}
		if !e.CanCorrect || e.Credits > billing.MaxWholeCredits-balance.Held-balance.Available {
			return domain.ErrCorrectionConflict
		}
		if err := restoreCreditedBudgets(tx, e); err != nil {
			return err
		}
		event := uuid.New()
		r = tx.Table("ai.money_event").Create(map[string]any{
			"id":               event,
			"scope_id":         scope,
			"actor_id":         e.ActorID,
			"request_id":       request,
			"event_key":        "correction/" + request.String(),
			"kind":             "correction",
			"available_delta":  e.Credits,
			"held_delta":       0,
			"spent_delta":      -e.Credits,
			"source_hash":      domain.Digest(in.SettlementID[:]),
			"source_reference": in.SettlementID.String(),
		})
		if r.Error != nil {
			return r.Error
		}
		r = tx.Table("ai.credit_correction").
			Clauses(clause.OnConflict{DoNothing: true}).
			Create(map[string]any{
				"request_id":    request,
				"settlement_id": in.SettlementID,
				"event_id":      event,
				"operator_id":   s.actor.ID,
				"command_id":    command,
				"reason":        in.Reason,
			})
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrCorrectionConflict
		}
		r = tx.Table("ai.account").
			Where("scope_id = ? AND version = ?", scope, balance.Version).
			Updates(map[string]any{
				"available": gorm.Expr("available + ?", e.Credits),
				"version":   gorm.Expr("version + 1"),
			})
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrCorrectionConflict
		}
		updated, err := readCreditSettlement(tx, request)
		out = updated.CreditSettlement
		return err
	})
	if err != nil {
		return domain.CreditSettlement{}, err
	}
	if s.heatmapInvalidator != nil {
		_ = s.heatmapInvalidator.InvalidateScope(ctx, out.ScopeID)
	}
	return out, nil
}

func restoreCreditedBudgets(tx *gorm.DB, e settlementEvidence) error {
	call := domain.Call{Scope: e.ScopeID}
	if e.ChargedProject && e.ProjectID != nil {
		call.Project = *e.ProjectID
	}
	if e.ChargedRun && e.RunID != nil {
		call.Run = *e.RunID
	}
	restored, err := budgetChange(tx, call, 0, -e.Credits)
	if err != nil {
		return err
	}
	if restored.Project != e.ChargedProject || restored.Run != e.ChargedRun {
		return domain.ErrCorrectionConflict
	}
	return nil
}
