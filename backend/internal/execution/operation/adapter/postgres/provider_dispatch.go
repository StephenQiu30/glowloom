package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

// ClaimProviderDispatch gives exactly one caller permission to send a request.
// A claimed call without a receipt stays uncertain forever; timeouts do not
// revoke the durable claim or permit a second provider request.
func (s *Store) ClaimProviderDispatch(ctx context.Context, identity application.ProviderDispatchIdentity) (application.ProviderDispatchResult, error) {
	if s == nil || s.db == nil {
		return application.ProviderDispatchResult{}, ErrUnavailable
	}
	if err := identity.Validate(); err != nil {
		return application.ProviderDispatchResult{}, err
	}
	var dispatch application.ProviderDispatchResult
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		if err := s.requireWorker(tx, identity.OperationID, true); err != nil {
			return err
		}
		var op struct {
			ProjectID             uuid.UUID
			Status                string
			ProviderRequestKey    *string
			ModelProfileVersionID *uuid.UUID
			PriceRuleVersionID    *uuid.UUID
		}
		result := tx.Table("operation.operation").
			Select("project_id, status, provider_request_key, model_profile_version_id, price_rule_version_id").
			Where("id = ? AND NOT is_delete", identity.OperationID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&op)
		if result.Error != nil {
			return fmt.Errorf("lock provider dispatch operation: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrNotFound
		}
		if op.ProjectID != identity.ProjectID || op.ProviderRequestKey == nil ||
			*op.ProviderRequestKey != identity.RequestKey || op.ModelProfileVersionID == nil ||
			*op.ModelProfileVersionID != identity.ModelProfileVersionID || op.PriceRuleVersionID == nil ||
			*op.PriceRuleVersionID != identity.PriceRuleVersionID {
			return application.ErrProviderCallConflict
		}
		var calls []providerCallRow
		if err := tx.Table("operation.provider_call").
			Select("id, create_time::text AS create_time, request_summary, request_key, model_profile_version_id, price_rule_version_id, response_summary, dispatch_started_at, receipt").
			Where("project_id = ? AND operation_id = ? AND action = ? AND attempt = ? AND NOT is_delete",
				identity.ProjectID, identity.OperationID, identity.Action, identity.Attempt).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&calls).Error; err != nil {
			return fmt.Errorf("lock provider dispatch call: %w", err)
		}
		if len(calls) != 1 || !callHasDispatchIdentity(calls[0], identity) {
			return application.ErrProviderCallConflict
		}
		call := calls[0]
		dispatch.DispatchStartedAt = call.DispatchStartedAt
		if len(call.Receipt) > 0 {
			var receipt application.ProviderReceipt
			if err := json.Unmarshal(call.Receipt, &receipt); err != nil || receipt.Identity != identity || call.DispatchStartedAt == nil {
				return application.ErrProviderCallConflict
			}
			dispatch.Receipt = &receipt
		}
		if call.DispatchStartedAt != nil {
			return nil
		}
		if op.Status != "submitting" || len(call.ResponseSummary) != 0 {
			return application.ErrProviderCallConflict
		}
		var cancelFound int
		cancelCheck := tx.Table("operation.operation_event").
			Select("1").
			Where("operation_id = ? AND reason = ? AND NOT is_delete", identity.OperationID, "user_cancel_requested").
			Limit(1).
			Scan(&cancelFound)
		if cancelCheck.Error != nil {
			return fmt.Errorf("check dispatch cancellation: %w", cancelCheck.Error)
		}
		if cancelCheck.RowsAffected > 0 {
			return application.ErrProviderDispatchCancelled
		}
		if err := s.checkStoredBillingBarrier(tx, identity.ProjectID, identity.OperationID); err != nil {
			return err
		}
		var unfundedFound int
		unfundedCheck := tx.Table("operation.operation o").
			Select("1").
			Joins("LEFT JOIN billing.reservation r ON r.id = o.reservation_id AND NOT r.is_delete").
			Where("o.id = ? AND greatest(coalesce(o.quote_micros, 0), coalesce(r.amount_micros, 0)) > 0", identity.OperationID).
			Where("r.cap_at_quote OR EXISTS(SELECT 1 FROM billing.project_wallet WHERE project_id = o.project_id)").
			Where(`r.id IS NULL OR r.status <> 'held' OR r.amount_micros < coalesce(o.quote_micros, 0)
			    OR ((coalesce((SELECT sum(a.amount_micros) FROM billing.wallet_allocation a
			                  WHERE a.reservation_id = r.id), 0) <> r.amount_micros
			      OR NOT EXISTS (SELECT 1 FROM billing.wallet_hold h WHERE h.reservation_id = r.id))
			      AND NOT EXISTS (
			        SELECT 1 FROM billing.credit_command c
			        JOIN billing.credit_hold h ON h.command_id = c.id AND h.id::text = c.result->>'hold_id'
			        JOIN workspace.project p ON p.id = o.project_id AND NOT p.is_delete
			        LEFT JOIN billing.project_wallet w ON w.project_id = p.id
			        WHERE c.caller_id = 'system:billing-operation' AND c.action = 'freeze' AND c.status = 'succeeded'
			          AND c.source_id = o.id AND c.scope_id = p.owner_scope_id
			          AND COALESCE(w.scope_id, p.owner_scope_id) = p.owner_scope_id
			          AND c.amount_micros = r.amount_micros AND h.amount_micros = c.amount_micros
			          AND h.scope_id = c.scope_id AND h.source_id = o.id AND h.status = 'held'
			          AND c.idempotency_key_hash = encode(sha256(convert_to('operation/'||o.id::text||'/freeze', 'UTF8')), 'hex')
			          AND (SELECT COALESCE(sum(a.amount_micros), 0) FROM billing.credit_hold_allocation a
			               WHERE a.hold_id = h.id AND a.scope_id = h.scope_id) = h.amount_micros
			      ))`).
			Limit(1).
			Scan(&unfundedFound)
		if unfundedCheck.Error != nil {
			return fmt.Errorf("verify dispatch funding: %w", unfundedCheck.Error)
		}
		if unfundedCheck.RowsAffected > 0 {
			return billingdomain.ErrWalletInsufficient
		}
		if err := s.admitManagedDispatch(ctx, tx, identity); err != nil {
			return err
		}
		var claimed struct{ DispatchStartedAt *time.Time }
		result = tx.Table("operation.provider_call").
			Model(&claimed).
			Clauses(clause.Returning{Columns: []clause.Column{{Name: "dispatch_started_at"}}}).
			Where("project_id = ? AND id = ? AND create_time = ?::timestamptz AND dispatch_started_at IS NULL AND NOT is_delete",
				identity.ProjectID, call.ID, call.CreateTime).
			Updates(map[string]any{
				"dispatch_started_at": gorm.Expr("now()"),
				"update_time":         gorm.Expr("now()"),
			})
		if result.Error != nil {
			return fmt.Errorf("claim provider dispatch: %w", result.Error)
		}
		if result.RowsAffected != 1 || claimed.DispatchStartedAt == nil {
			return application.ErrProviderCallConflict
		}
		dispatch.DispatchStartedAt = claimed.DispatchStartedAt
		dispatch.Claimed = true
		return nil
	})
	if err != nil {
		return application.ProviderDispatchResult{}, err
	}
	return dispatch, nil
}

func callHasDispatchIdentity(call providerCallRow, identity application.ProviderDispatchIdentity) bool {
	return callRequiresDispatch(call.RequestSummary) && call.RequestKey != nil &&
		*call.RequestKey == identity.RequestKey && call.ModelProfileVersionID != nil &&
		*call.ModelProfileVersionID == identity.ModelProfileVersionID && call.PriceRuleVersionID != nil &&
		*call.PriceRuleVersionID == identity.PriceRuleVersionID
}

func callRequiresDispatch(summary []byte) bool {
	var fields struct {
		DispatchContract string `json:"dispatch_contract"`
	}
	return json.Unmarshal(summary, &fields) == nil && fields.DispatchContract == "v1"
}

func validateNewDispatchAttempt(tx *gorm.DB, identity application.ProviderDispatchIdentity) error {
	if err := identity.Validate(); err != nil {
		return err
	}
	var previous []providerCallRow
	if err := tx.Table("operation.provider_call").
		Select("attempt, request_summary, request_key, model_profile_version_id, price_rule_version_id, outcome, response_summary").
		Where("project_id = ? AND operation_id = ? AND action = ? AND NOT is_delete", identity.ProjectID, identity.OperationID, "submit").
		Order("attempt").
		Scan(&previous).Error; err != nil {
		return fmt.Errorf("read earlier provider dispatch attempts: %w", err)
	}
	if len(previous) != int(identity.Attempt)-1 {
		return application.ErrProviderCallConflict
	}
	for index, call := range previous {
		var state struct{ State string }
		if call.Attempt != int32(index)+1 || !callHasDispatchIdentity(call, identity) ||
			call.Outcome != "error" || json.Unmarshal(call.ResponseSummary, &state) != nil || state.State != "not_submitted" {
			return application.ErrProviderCallConflict
		}
	}
	return nil
}

func rejectManualExecutedCall(tx *gorm.DB, projectID, operationID uuid.UUID) error {
	var found int
	res := tx.Table("operation.provider_call").
		Select("1").
		Where("project_id = ? AND operation_id = ? AND NOT is_delete", projectID, operationID).
		Where(`cost_micros > 0
			OR (action = 'submit' AND response_summary ->> 'state' = 'completed')
			OR (action = 'query' AND response_summary ->> 'state' IN ('succeeded', 'failed', 'confirmed_not_exist'))
			OR (action = 'cancel' AND response_summary ->> 'state' = 'cancelled')`).
		Limit(1).
		Scan(&found)
	if res.Error != nil {
		return fmt.Errorf("check manual provider execution evidence: %w", res.Error)
	}
	if res.RowsAffected > 0 {
		return application.ErrProviderCallConflict
	}
	return nil
}
