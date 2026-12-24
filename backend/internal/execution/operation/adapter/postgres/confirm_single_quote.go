package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	auditapp "github.com/StephenQiu30/glowloom-server/backend/internal/audit/application"
	billingapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// QuoteStaleError carries the ordered reasons observed while the quote is locked.
type QuoteStaleError struct{ Reasons []string }

func (e *QuoteStaleError) Error() string { return application.ErrQuoteStale.Error() }
func (e *QuoteStaleError) Unwrap() error { return application.ErrQuoteStale }

// ConfirmSingleQuote replays the first committed outcome for one request key.
// Other target types require their version tables and are rejected until their
// owner modules provide a lockable target reader.
func (s *Store) ConfirmSingleQuote(ctx context.Context, actor identityapp.Principal, input application.ConfirmSingleQuoteInput) (application.ConfirmSingleQuoteResult, error) {
	if s == nil || s.db == nil {
		return application.ConfirmSingleQuoteResult{}, ErrUnavailable
	}
	if err := input.Validate(); err != nil {
		return application.ConfirmSingleQuoteResult{}, err
	}
	key := singleConfirmationKey(actor, input)
	outcome, err := s.withConfirmationKey(ctx, actor, key, func(store *Store, lockedKey confirmationKey) (confirmationOutcome, error) {
		result, confirmErr := store.confirmSingleQuote(ctx, actor, input, &lockedKey)
		encoded, encodeErr := makeConfirmationOutcome(result, confirmErr)
		if encodeErr != nil {
			return confirmationOutcome{}, encodeErr
		}
		return encoded, confirmErr
	})
	var result application.ConfirmSingleQuoteResult
	if len(outcome.Result) > 0 {
		if decodeErr := json.Unmarshal(outcome.Result, &result); decodeErr != nil {
			return application.ConfirmSingleQuoteResult{}, fmt.Errorf("decode single confirmation result: %w", decodeErr)
		}
	}
	return result, err
}

func (s *Store) confirmSingleQuote(ctx context.Context, actor identityapp.Principal, input application.ConfirmSingleQuoteInput, key *confirmationKey) (application.ConfirmSingleQuoteResult, error) {
	var result application.ConfirmSingleQuoteResult
	var stale error
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireProject(tx, actor, input.ProjectID, true); err != nil {
			return err
		}
		if err := requireAgentOperationOwner(tx, actor, input.ProjectID, input.OperationID); err != nil {
			return err
		}
		submissionID, err := s.lockEditorConfirmation(ctx, tx, actor, input)
		if err != nil {
			return err
		}
		var row operationRow
		read := tx.Table("operation.operation AS o").
			Select(`o.id, o.project_id, o.batch_id, o.target_type, o.target_id,
				o.target_key, o.target_version_no, o.capability, o.mode,
				o.model_profile_version_id, o.price_rule_version_id, o.params,
				o.output_count, o.input_hash, o.origin, o.status, o.quote_micros,
				o.quote_detail, o.quote_expires_at, o.reused_from_id,
				o.force_regenerate, o.reservation_id, o.confirmed_at,
				o.settled_micros, o.region, o.create_time, o.source_context`).
			Joins("JOIN workspace.project AS p ON p.id = o.project_id").
			Where("o.id = ? AND o.project_id = ? AND p.org_id = ? AND p.status = 'active' AND NOT p.is_delete AND NOT o.is_delete", input.OperationID, input.ProjectID, actor.OrgID).
			Clauses(
				clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "o"}},
				clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "p"}},
			).
			Scan(&row)
		if read.Error != nil {
			return fmt.Errorf("lock quote to confirm: %w", read.Error)
		}
		if read.RowsAffected != 1 {
			return ErrNotFound
		}
		quoted := row.domain()
		quoted.Source, err = decodeCanvasSource(row.SourceContext)
		if err != nil {
			return err
		}
		if err := quoted.Validate(); err != nil {
			return fmt.Errorf("validate locked quote: %w", err)
		}
		if quoted.Status != domain.StatusQuoted || quoted.BatchID != nil ||
			quoted.ReservationID != nil || quoted.ConfirmedAt != nil || quoted.Origin == "upload" {
			return domain.ErrQuoteNotConfirmable
		}
		if quoted.TargetType != "free" || quoted.TargetVersionNo != nil ||
			quoted.ModelProfileVersionID == nil {
			return application.ErrConfirmationTargetUnavailable
		}
		var sourceChanged bool
		if quoted.Source != nil && quoted.Source.ShotID != nil {
			sourceChanged, err = s.storyboardSourceChanged(tx, quoted)
			if err != nil {
				return err
			}
		}
		if err := s.checkStoredBillingBarrier(tx, quoted.ProjectID, quoted.ID); err != nil {
			return err
		}
		confirmedAt := time.Now().UTC()
		currentModel, currentPrice, err := s.withDB(tx).ReadCurrentQuoteCatalog(ctx, actor, quoted, confirmedAt)
		if err != nil {
			return err
		}
		reuseAvailable, err := s.withDB(tx).ReadReuseSourceAvailable(ctx, actor, quoted)
		if err != nil {
			return err
		}
		reasons, err := application.QuoteFreshnessReasons(quoted, application.QuoteCurrentFacts{
			Now: confirmedAt, ModelProfileVersionID: currentModel,
			PriceRuleVersionID:     currentPrice,
			ReuseSourceUnavailable: !reuseAvailable,
			CanvasSourceChanged:    sourceChanged,
		})
		if err != nil {
			return err
		}
		if len(reasons) > 0 {
			write := tx.Table("operation.operation").
				Where("id = ? AND project_id = ? AND status = 'quoted'", quoted.ID, quoted.ProjectID).
				Updates(map[string]any{
					"status":       "expired",
					"failure_code": reasons[0],
					"update_time":  confirmedAt,
				})
			if write.Error != nil {
				return fmt.Errorf("expire stale quote: %w", write.Error)
			}
			if write.RowsAffected != 1 {
				return domain.ErrQuoteNotConfirmable
			}
			stale = &QuoteStaleError{Reasons: reasons}
			return nil
		}
		if err := s.checkWorkflowInputsForSubmission(tx, quoted.ID, quoted.ProjectID, actor); err != nil {
			return err
		}
		var model struct{ ModelKey string }
		read = tx.Table("catalog.model_profile_version AS v").
			Select("m.model_key").
			Joins("JOIN catalog.model_profile AS m ON m.id = v.model_profile_id").
			Where("v.id = ? AND NOT v.is_delete AND NOT m.is_delete", *quoted.ModelProfileVersionID).
			Scan(&model)
		if read.Error != nil {
			return fmt.Errorf("read confirmation model key: %w", read.Error)
		}
		if read.RowsAffected != 1 || model.ModelKey == "" {
			return application.ErrQuoteStale
		}
		commercial, err := s.commercialPriceReady(ctx, tx, quoted.PriceRuleVersionID)
		if err != nil {
			return err
		}
		if !commercial {
			// Administrative trials have their own frozen and rechecked supplier ceiling.
			var trialCount int64
			if err := tx.Table("operation.provider_trial").
				Where("operation_id = ? AND actor_id = ?", quoted.ID, actor.ID).
				Limit(1).
				Count(&trialCount).Error; err != nil {
				return err
			}
			commercial = trialCount > 0
		}
		var costs application.QuoteCostDetail
		if len(quoted.QuoteDetail) != 0 {
			if err := json.Unmarshal(quoted.QuoteDetail, &costs); err != nil {
				return fmt.Errorf("decode frozen billing strategy: %w", err)
			}
		}
		reserve, err := s.billingStore(tx).ReserveInTransaction(ctx, tx, billingapp.ReserveInput{Actor: actor,
			ProjectID: quoted.ProjectID, OperationID: quoted.ID, ActorID: actor.ID,
			AmountMicros: *quoted.QuoteMicros, WholeCredits: costs.WholeCredits, CommercialPriceReady: commercial, ReusedResult: quoted.ReusedFromID != nil, ModelKey: &model.ModelKey,
			Region: quoted.Region, OccurredAt: confirmedAt,
		})
		if err != nil {
			return err
		}
		// Budget contention can cross quote expiry or a future price's
		// effective instant. Recheck time-based facts after acquiring its lock.
		confirmedAt = time.Now().UTC()
		currentModel, currentPrice, err = s.withDB(tx).ReadCurrentQuoteCatalog(ctx, actor, quoted, confirmedAt)
		if err != nil {
			return err
		}
		reasons, err = application.QuoteFreshnessReasons(quoted, application.QuoteCurrentFacts{
			Now: confirmedAt, ModelProfileVersionID: currentModel,
			PriceRuleVersionID:     currentPrice,
			ReuseSourceUnavailable: !reuseAvailable,
		})
		if err != nil {
			return err
		}
		if len(reasons) > 0 {
			return &QuoteStaleError{Reasons: reasons}
		}
		write := tx.Table("operation.operation").
			Where("id = ? AND project_id = ? AND status = 'quoted'", quoted.ID, quoted.ProjectID).
			Updates(map[string]any{
				"status":               "confirmed",
				"reservation_id":       reserve.ReservationID,
				"confirmed_at":         confirmedAt,
				"confirmed_by":         actor.ID,
				"provider_request_key": "lv-" + quoted.ID.String(),
				"workflow_id":          "operation/" + quoted.ID.String(),
				"update_time":          confirmedAt,
			})
		if write.Error != nil {
			return fmt.Errorf("confirm quoted operation: %w", write.Error)
		}
		if write.RowsAffected != 1 {
			return domain.ErrQuoteNotConfirmable
		}
		if submissionID != nil {
			if err := tx.Table("operation.prompt_submission").
				Where("id = ?", *submissionID).
				Update("state", "accepted").Error; err != nil {
				return err
			}
		}
		events, err := application.SingleConfirmationEvents(actor, quoted, reserve.ReservationID,
			model.ModelKey, input.RequestID, confirmedAt)
		if err != nil {
			return err
		}
		for _, event := range events {
			if event.Topic == "glowloom.audit.recorded" {
				if _, err := auditapp.NewRecordedActionParser().Parse(inbox.Record{
					Topic: event.Topic, Key: []byte(event.PartitionKey), Value: event.Payload,
				}); err != nil {
					return fmt.Errorf("validate confirmation audit: %w", err)
				}
			}
			write = tx.Table("infra.outbox").Create(map[string]any{
				"id":            event.ID,
				"topic":         event.Topic,
				"partition_key": event.PartitionKey,
				"payload":       platformdb.JSONB(event.Payload),
			})
			if write.Error != nil {
				return fmt.Errorf("insert confirmation event: %w", write.Error)
			}
			if write.RowsAffected != 1 {
				return errors.New("confirmation event was not inserted")
			}
		}
		result = application.ConfirmSingleQuoteResult{
			ReservationID:   reserve.ReservationID,
			AvailableMicros: reserve.AvailableMicros,
			BudgetRevision:  reserve.BudgetRevision,
		}
		if key != nil && key.requestID != uuid.Nil {
			outcome, err := makeConfirmationOutcome(result, nil)
			if err != nil {
				return err
			}
			if err := insertConfirmationOutcome(tx, *key, outcome); err != nil {
				return err
			}
		}
		return taskruntime.Enqueue(ctx, tx, "operation.run", quoted.ID.String(), confirmedAt)
	})
	if err != nil {
		return application.ConfirmSingleQuoteResult{}, fmt.Errorf("confirm single quote transaction: %w", err)
	}
	if stale != nil {
		return application.ConfirmSingleQuoteResult{}, stale
	}
	return result, nil
}

var _ application.SingleQuoteConfirmer = (*Store)(nil)
