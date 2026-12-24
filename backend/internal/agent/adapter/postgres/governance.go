package postgres

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ReviewRun reads the original control and ledger rows, including after a later
// stop. It does not synchronize reservations or require a live Agent process.
func (s *Store) ReviewRun(ctx context.Context, actor identity.Principal, pid, rid uuid.UUID) (app.RunReview, error) {
	result := app.RunReview{RunID: rid, Decisions: []app.DecisionReview{}}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var source authorityRow
		res := tx.Table("agent_business.run_authorization").
			Select("scope, session_id, budget_micros").
			Where("root_run_id = ?", rid).
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&source)
		if res.Error != nil {
			return res.Error
		}
		var scope domain.Scope
		if res.RowsAffected != 1 || json.Unmarshal(source.Scope, &scope) != nil || scope.ActorID != actor.ID || scope.OrgID != actor.OrgID || scope.ScopeID != actor.ScopeID || scope.ProjectID != pid {
			return domain.ErrNotFound
		}
		if err := s.request(tx, actor, pid, false); err != nil {
			return err
		}
		var rows []controlReviewRow
		if err := tx.Table("agent_business.control_decision").Select("decision_id,body,delivery_state,applied_receipt").Where("root_run_id=?", rid).Order("authorization_revision DESC").Find(&rows).Error; err != nil {
			return err
		}
		var confirmations []struct {
			SubmissionID uuid.UUID
			Status       string
		}
		if err := tx.Table("agent_business.call_receipt").Select("submission_id,status").Where("root_run_id=? AND kind=? AND name IN ?", rid, domain.CallKindTool, []string{"operation_confirm", "operation_batch_confirm"}).Find(&confirmations).Error; err != nil {
			return err
		}
		confirmed := make(map[uuid.UUID]string, len(confirmations))
		for _, row := range confirmations {
			if _, exists := confirmed[row.SubmissionID]; exists {
				return domain.ErrInvalid
			}
			confirmed[row.SubmissionID] = row.Status
		}
		for _, row := range rows {
			d, delivery, receipt, err := decodeControlReceipt(row)
			if err != nil {
				return err
			}
			if d.DecisionID != row.DecisionID || d.RootRunID != rid || d.ProjectID != pid || d.SessionID != source.SessionID || d.ActorID != actor.ID || d.OrgID != actor.OrgID || d.ScopeID != actor.ScopeID {
				return domain.ErrInvalid
			}
			view := app.DecisionReview{ID: d.DecisionID, ProposalID: d.ProposalID, Action: d.Action, Revision: d.AuthorizationRevision, Delivery: delivery}
			if receipt != nil {
				view.ExecutionRevision = &receipt.ExecutionRevision
			}
			if d.Action == "approve" {
				view.Confirmation = confirmed[domain.ContinuationID(rid, d.DecisionID)]
			}
			result.Decisions = append(result.Decisions, view)
		}
		cost, err := s.rootCostProjection(tx, domain.Authority{Admission: domain.Admission{RootRunID: rid, Scope: scope, BudgetMicros: source.BudgetMicros}})
		if errors.Is(err, domain.ErrUnavailable) {
			return nil
		}
		if err != nil {
			return err
		}
		result.Cost = &app.RunChargeReview{PendingMicros: cost.PendingCommitment, SettledMicros: cost.SettledCharge}
		return nil
	})
	if err != nil {
		return app.RunReview{}, err
	}
	return result, nil
}
