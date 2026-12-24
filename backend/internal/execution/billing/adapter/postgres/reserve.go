package postgres

import (
	"context"
	"fmt"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
)

// ReserveInTransaction locks the project budget and writes one held
// reservation, budget revision, and reserve ledger entry. The caller must
// recheck and lock the quoted operation and attach ReservationID in the same
// transaction; this method neither commits nor starts a workflow.
func (s *Store) ReserveInTransaction(ctx context.Context, tx *gorm.DB, input application.ReserveInput) (application.ReserveResult, error) {
	if s == nil || s.db == nil || tx == nil {
		return application.ReserveResult{}, ErrUnavailable
	}
	if err := input.Validate(); err != nil {
		return application.ReserveResult{}, err
	}
	tx = tx.WithContext(ctx)
	if input.Actor.ID != input.ActorID {
		return application.ReserveResult{}, identityapp.ErrForbidden
	}
	if err := s.requireProject(tx, input.Actor, input.ProjectID, true); err != nil {
		return application.ReserveResult{}, err
	}
	var budget domain.Budget
	row := tx.Table("billing.budget").
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Select("id, project_id, limit_micros, reserved_micros, settled_micros, is_overrun, revision").
		Where("project_id = ? AND NOT is_delete", input.ProjectID).
		Scan(&budget)
	if row.Error != nil {
		return application.ReserveResult{}, fmt.Errorf("lock confirmation budget: %w", row.Error)
	}
	if row.RowsAffected != 1 {
		return application.ReserveResult{}, ErrNotFound
	}
	previousRevision := budget.Revision
	if err := budget.Reserve(input.AmountMicros); err != nil {
		return application.ReserveResult{}, fmt.Errorf("reserve confirmation budget: %w", err)
	}
	availableMicros, err := budget.AvailableMicros()
	if err != nil {
		return application.ReserveResult{}, fmt.Errorf("calculate confirmation balance: %w", err)
	}
	reservationID := uuid.New()
	row = tx.Select("id", "project_id", "operation_id", "amount_micros", "status", "create_time", "cap_at_quote", "whole_credits").
		Create(&reservationRecord{
			ID:           reservationID,
			ProjectID:    input.ProjectID,
			OperationID:  input.OperationID,
			AmountMicros: input.AmountMicros,
			Status:       "held",
			CreateTime:   input.OccurredAt.UTC(),
			CapAtQuote:   true,
			WholeCredits: input.WholeCredits,
		})
	if row.Error != nil {
		return application.ReserveResult{}, fmt.Errorf("insert confirmation reservation: %w", row.Error)
	}
	if row.RowsAffected != 1 {
		return application.ReserveResult{}, fmt.Errorf("insert confirmation reservation: wrote %d rows", row.RowsAffected)
	}
	if s.creditOperationSagaEnable {
		if err := queueOperationCreditFreeze(tx, input); err != nil {
			return application.ReserveResult{}, fmt.Errorf("queue operation credit freeze: %w", err)
		}
	} else if err := holdWallet(tx, input, reservationID); err != nil {
		return application.ReserveResult{}, fmt.Errorf("reserve wallet: %w", err)
	}
	row = tx.Model(&budgetRecord{}).
		Where("id = ? AND project_id = ? AND revision = ? AND NOT is_delete", budget.ID, input.ProjectID, previousRevision).
		Updates(map[string]any{
			"reserved_micros": budget.ReservedMicros,
			"revision":        gorm.Expr("revision + 1"),
		})
	if row.Error != nil {
		return application.ReserveResult{}, fmt.Errorf("update confirmation budget: %w", row.Error)
	}
	if row.RowsAffected != 1 {
		return application.ReserveResult{}, domain.ErrBudgetRevision
	}
	operationID := input.OperationID
	actorID := input.ActorID
	row = tx.Select("id", "project_id", "entry_type", "amount_micros", "operation_id", "episode_id", "shot_id", "model_key", "region", "create_time", "create_by").
		Create(&ledgerEntryRecord{
			ID:           uuid.New(),
			ProjectID:    input.ProjectID,
			EntryType:    "reserve",
			AmountMicros: input.AmountMicros,
			OperationID:  &operationID,
			EpisodeID:    input.EpisodeID,
			ShotID:       input.ShotID,
			ModelKey:     input.ModelKey,
			Region:       input.Region,
			CreateTime:   input.OccurredAt.UTC(),
			CreateBy:     &actorID,
		})
	if row.Error != nil {
		return application.ReserveResult{}, fmt.Errorf("insert confirmation reserve ledger: %w", row.Error)
	}
	if row.RowsAffected != 1 {
		return application.ReserveResult{}, fmt.Errorf("insert confirmation reserve ledger: wrote %d rows", row.RowsAffected)
	}
	return application.ReserveResult{
		ReservationID: reservationID, AvailableMicros: availableMicros,
		BudgetRevision: budget.Revision,
	}, nil
}

func queueOperationCreditFreeze(tx *gorm.DB, input application.ReserveInput) error {
	if input.AmountMicros == 0 && input.ReusedResult {
		return nil
	}
	payer, err := walletPayerForReserve(tx, input)
	if err != nil {
		return err
	}
	if payer == uuid.Nil {
		if input.AmountMicros > 0 {
			return domain.ErrWalletInsufficient
		}
		return nil
	}
	if payer != input.Actor.ScopeID {
		return domain.ErrWalletPayerChanged
	}
	if !input.CommercialPriceReady {
		return domain.ErrWalletPriceUnavailable
	}
	if input.AmountMicros == 0 {
		return nil
	}
	command := application.CreditCommand{
		CallerID:       application.CreditOperationCallerID,
		IdempotencyKey: "operation/" + input.OperationID.String() + "/freeze",
		ScopeID:        payer,
		Action:         application.CreditFreeze,
		SourceID:       input.OperationID,
		AmountMicros:   input.AmountMicros,
		ModelKey:       input.ModelKey,
		Reason:         "operation reservation " + input.OperationID.String(),
	}
	if _, err := submitCreditCommandTx(tx, command, input.OccurredAt.UTC()); err != nil {
		return err
	}
	return nil
}
