package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type operationCreditFreeze struct {
	HoldID  *uuid.UUID
	ScopeID uuid.UUID
	Status  string
}

type creditSettlementOutcomeEvent struct {
	EventType string `json:"event_type"`
	application.CreditSettlementOutcome
}

func findOperationCreditFreeze(tx *gorm.DB, operationID uuid.UUID) (operationCreditFreeze, bool, error) {
	var freezes []operationCreditFreeze
	result := tx.Table("billing.credit_command").
		Select("NULLIF(result->>'hold_id','')::uuid AS hold_id, scope_id, status").
		Where("caller_id = ? AND action = ? AND source_id = ?",
			application.CreditOperationCallerID, "freeze", operationID).
		Scan(&freezes)
	if result.Error != nil {
		return operationCreditFreeze{}, false, fmt.Errorf("read operation credit freeze: %w", result.Error)
	}
	if len(freezes) > 1 {
		return operationCreditFreeze{}, false, application.ErrCreditOutcomeConflict
	}
	if len(freezes) == 0 {
		return operationCreditFreeze{}, false, nil
	}
	return freezes[0], true, nil
}

// CheckOperationCreditFreeze gates workflow reload on the queued freeze and
// its held funds. Operations that used the synchronous wallet have no command.
func (s *Store) CheckOperationCreditFreeze(ctx context.Context, operationID uuid.UUID) error {
	if s == nil || s.db == nil || operationID == uuid.Nil {
		return ErrUnavailable
	}
	if _, ok := s.db.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return ErrUnavailable
	}
	tx := s.db.WithContext(ctx)
	freeze, found, err := findOperationCreditFreeze(tx, operationID)
	if err != nil || !found {
		return err
	}
	if freeze.Status != "succeeded" {
		return application.ErrCreditFreezePending
	}
	held, err := operationCreditHoldIsHeld(tx, freeze)
	if err != nil {
		return err
	}
	if !held {
		return application.ErrCreditOutcomeConflict
	}
	return nil
}

func operationCreditHoldIsHeld(tx *gorm.DB, freeze operationCreditFreeze) (bool, error) {
	if freeze.HoldID == nil || *freeze.HoldID == uuid.Nil {
		return false, application.ErrCreditOutcomeConflict
	}
	var status string
	hold := tx.Table("billing.credit_hold").
		Select("status").
		Where("id = ? AND scope_id = ?", *freeze.HoldID, freeze.ScopeID).
		Scan(&status)
	if hold.Error != nil {
		return false, fmt.Errorf("read operation credit hold: %w", hold.Error)
	}
	return hold.RowsAffected == 1 && status == "held", nil
}

// QueueOperationCreditSettlementOutcomeInTransaction writes the operation's
// immutable SAGA fact to Outbox in the caller-owned transaction.
func (s *Store) QueueOperationCreditSettlementOutcomeInTransaction(
	ctx context.Context,
	tx *gorm.DB,
	operationID uuid.UUID,
	outcome string,
	amountMicros int64,
	occurredAt time.Time,
) error {
	if s == nil || s.db == nil || tx == nil || operationID == uuid.Nil || occurredAt.IsZero() {
		return ErrUnavailable
	}
	if outcome != "unknown" && outcome != "succeeded" && outcome != "failed" || amountMicros < 0 || outcome != "succeeded" && amountMicros != 0 {
		return application.ErrCreditOutcomeConflict
	}
	freeze, found, err := findOperationCreditFreeze(tx.WithContext(ctx), operationID)
	if err != nil || !found {
		return err
	}
	if freeze.Status == "insufficient" || freeze.Status == "failed" {
		return nil
	}
	if freeze.Status != "succeeded" {
		return application.ErrCreditFreezePending
	}
	if freeze.HoldID == nil || *freeze.HoldID == uuid.Nil {
		return application.ErrCreditOutcomeConflict
	}
	return queueCreditSettlementOutcomeTx(tx.WithContext(ctx), freeze.ScopeID, *freeze.HoldID, outcome, amountMicros, occurredAt.UTC())
}

func queueCreditSettlementOutcomeTx(
	tx *gorm.DB,
	scopeID, holdID uuid.UUID,
	outcome string,
	amountMicros int64,
	occurredAt time.Time,
) error {
	eventID := uuid.NewSHA1(uuid.NameSpaceURL, []byte(fmt.Sprintf("glowloom.credit.operation/%s/%s/%d", holdID, outcome, amountMicros)))
	event := creditSettlementOutcomeEvent{
		EventType: application.CreditSettlementOutcomeTopic,
		CreditSettlementOutcome: application.CreditSettlementOutcome{
			EventID: eventID, ScopeID: scopeID, HoldID: holdID,
			Outcome: outcome, AmountMicros: amountMicros, OccurredAt: occurredAt.UTC(),
		},
	}
	payload, err := json.Marshal(event)
	if err != nil {
		return fmt.Errorf("encode operation credit settlement outcome: %w", err)
	}
	// The outbox key includes its partition timestamp. Serialize this stable
	// business identity before checking every partition; id alone is not unique.
	if err := advisoryLockExtended(tx, "billing/operation-credit-outcome/"+eventID.String()); err != nil {
		return fmt.Errorf("lock operation credit settlement outcome: %w", err)
	}
	var rows []struct {
		Topic, PartitionKey string
		Payload             platformdb.JSONB
		IsDelete            bool
	}
	read := tx.Table("infra.outbox").
		Select("topic, partition_key, payload, is_delete").
		Where("id = ?", eventID).
		Scan(&rows)
	if read.Error != nil {
		return fmt.Errorf("verify operation credit settlement outcome replay: %w", read.Error)
	}
	if len(rows) != 0 {
		if len(rows) != 1 {
			return application.ErrCreditOutcomeConflict
		}
		row := rows[0]
		var existing creditSettlementOutcomeEvent
		if row.Topic != event.EventType || row.PartitionKey != scopeID.String() || row.IsDelete ||
			json.Unmarshal(row.Payload, &existing) != nil ||
			existing.EventType != event.EventType || existing.EventID != event.EventID ||
			existing.ScopeID != scopeID || existing.HoldID != holdID ||
			existing.Outcome != outcome || existing.AmountMicros != amountMicros {
			return application.ErrCreditOutcomeConflict
		}
		return nil
	}
	if err := exactlyOne(insertOutboxEvent(tx, eventID, application.CreditSettlementOutcomeTopic, scopeID.String(), payload)); err != nil {
		return fmt.Errorf("queue operation credit settlement outcome: %w", err)
	}
	return nil
}
