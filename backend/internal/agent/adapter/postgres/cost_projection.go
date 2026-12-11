package postgres

import (
	"context"
	"math"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// CostProjection supplies the Gateway's frozen billing evidence in the caller's transaction.
type CostProjection func(*gorm.DB, uuid.UUID) *gorm.DB

// ToolReceiptProjection supplies this run's original tool receipt identities.
func ToolReceiptProjection(tx *gorm.DB, run uuid.UUID) *gorm.DB {
	return tx.Table("agent_business.call_receipt").Select("receipt_id", "root_run_id").
		Where("root_run_id = ? AND kind = ?", run, domain.CallKindTool)
}

// CostSnapshot reads the new single ledger through Execution's public cost projection.
func (s *Store) CostSnapshot(ctx context.Context, id uuid.UUID) (domain.RootCostSnapshot, error) {
	var out domain.RootCostSnapshot
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, id)
		if err != nil {
			return err
		}
		if err = s.worker(tx, a); err != nil {
			return err
		}
		out, err = s.rootCostProjection(tx, a)
		return err
	})
	return out, err
}
func (s *Store) rootCostProjection(tx *gorm.DB, a domain.Authority) (domain.RootCostSnapshot, error) {
	out := domain.RootCostSnapshot{RootRunID: a.RootRunID, AuthorizedLimit: a.BudgetMicros, Currency: "CNY", Unit: "micros", Evidence: []domain.RootCostEvidence{}}
	var rows []struct {
		ReceiptID                                                   uuid.UUID
		Kind, Status                                                string
		MaxMicros, CostMicros                                       int64
		RequestID, ProjectID, ScopeID, ActorID, RunID, SettlementID *uuid.UUID
		AIState                                                     *string
		HeldMicros, ChargedMicros, ReservedMicros                   *int64
	}
	if s.costSource == nil {
		return out, domain.ErrUnavailable
	}
	err := tx.Table("agent_business.call_receipt AS c").
		Select("c.receipt_id, c.kind, c.status, c.max_micros, c.cost_micros, v.request_id, v.project_id, v.scope_id, v.actor_id, v.run_id, v.settlement_id, v.state AS ai_state, v.held_micros, v.charged_micros, v.reserved_micros").
		Joins("LEFT JOIN (?) AS v ON (v.receipt_id = c.receipt_id OR (c.kind = ? AND v.request_id = c.receipt_id)) AND v.run_id = c.root_run_id",
			s.costSource(tx, a.RootRunID), domain.CallKindModel).
		Where("c.root_run_id = ?", a.RootRunID).Order("c.receipt_id").Find(&rows).Error
	if err != nil {
		return out, err
	}
	for _, row := range rows {
		e := domain.RootCostEvidence{ReceiptID: row.ReceiptID}
		switch {
		case row.RequestID != nil:
			if row.ProjectID == nil || *row.ProjectID != a.Scope.ProjectID || row.ScopeID == nil || *row.ScopeID != a.Scope.ScopeID || row.ActorID == nil || *row.ActorID != a.Scope.ActorID || row.RunID == nil || *row.RunID != a.RootRunID || row.AIState == nil || row.HeldMicros == nil || row.ChargedMicros == nil || row.ReservedMicros == nil || *row.ReservedMicros > row.MaxMicros {
				return out, domain.ErrUnavailable
			}
			// Lifecycle alone cannot release capacity. Terminal requests must
			// agree with their original monetary closure, including zero cost.
			terminal := *row.AIState == "settled" || *row.AIState == "released"
			if terminal && *row.HeldMicros != 0 || *row.AIState == "settled" && row.SettlementID == nil || *row.AIState == "released" && *row.ChargedMicros != 0 || !terminal && (*row.ChargedMicros != 0 || row.SettlementID != nil) {
				return out, domain.ErrUnavailable
			}
			e.OperationID = row.RequestID
			e.ReservationID = row.RequestID
			e.SettlementID = row.SettlementID
			e.PendingCommitment = *row.HeldMicros
			e.SettledCharge = *row.ChargedMicros
		case row.Kind == domain.CallKindModel && (row.Status == domain.CallStatusInFlight || row.Status == domain.CallStatusUnknown):
			e.PendingCommitment = row.MaxMicros
		case row.CostMicros != 0:
			return out, domain.ErrUnavailable
		}
		if e.PendingCommitment < 0 || e.SettledCharge < 0 || out.PendingCommitment > math.MaxInt64-e.PendingCommitment || out.SettledCharge > math.MaxInt64-e.SettledCharge {
			return out, domain.ErrUnavailable
		}
		out.PendingCommitment += e.PendingCommitment
		out.SettledCharge += e.SettledCharge
		out.Evidence = append(out.Evidence, e)
	}
	if out.PendingCommitment > math.MaxInt64-out.SettledCharge {
		return out, domain.ErrUnavailable
	}
	out.Remaining = max(int64(0), out.AuthorizedLimit-out.PendingCommitment-out.SettledCharge)
	out.Unallocated = out.Remaining
	return out, nil
}
