package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"strings"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"

	"github.com/google/uuid"
	"gorm.io/gorm"

	catalogdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

type providerCallRow struct {
	ID                    uuid.UUID
	Attempt               int32
	CreateTime            string
	Outcome               application.ProviderCallOutcome
	ProviderTaskID        *string
	RequestSummary        []byte
	RequestKey            *string
	ModelProfileVersionID *uuid.UUID
	PriceRuleVersionID    *uuid.UUID
	ResponseSummary       []byte
	Usage                 []byte
	CostMicros            *int64
	ProcurementCostMicros *int64
	DispatchStartedAt     *time.Time
	Receipt               []byte
}

const manualNotExecutedReason = "manual_not_executed"

// RecordManualNotExecuted stores an administrator's private decision before a
// resolve_manual signal is sent. The caller must be an authenticated command;
// this method checks current administrator membership again under the row lock.
func (s *Store) RecordManualNotExecuted(ctx context.Context, input application.ManualNotExecutedInput) error {
	if s == nil || s.db == nil {
		return ErrUnavailable
	}
	if err := input.Validate(); err != nil {
		return err
	}
	return taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		if input.Actor.ID != input.AdminID {
			return application.ErrManualResolutionUnverified
		}
		if err := s.requirePlatform(tx, input.Actor); err != nil {
			return err
		}
		var op struct {
			ProjectID uuid.UUID
			Status    string
		}
		result := tx.Raw(`
			SELECT project_id, status FROM operation.operation
			WHERE id = ?::uuid AND NOT is_delete FOR UPDATE
		`, input.OperationID.String()).Scan(&op)
		if result.Error != nil {
			return fmt.Errorf("lock manual provider operation: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrNotFound
		}
		if err := s.requireProject(tx, input.Actor, op.ProjectID, true); err != nil {
			return err
		}
		if err := rejectManualExecutedCall(tx, op.ProjectID, input.OperationID); err != nil {
			return err
		}
		var previous []struct{ Detail []byte }
		if err := tx.Raw(`
			SELECT detail FROM operation.operation_event
			WHERE operation_id = ?::uuid AND to_status = 'manual'
			  AND reason = ? AND NOT is_delete
		`, input.OperationID.String(), manualNotExecutedReason).Scan(&previous).Error; err != nil {
			return fmt.Errorf("read manual resolution replay: %w", err)
		}
		if len(previous) > 0 {
			want, err := json.Marshal(map[string]string{
				"admin_id": input.AdminID.String(), "evidence": input.Evidence,
			})
			if err != nil {
				return err
			}
			if len(previous) == 1 && jsonEqual(previous[0].Detail, want) {
				return nil
			}
			return application.ErrProviderCallConflict
		}
		if op.Status != "manual" {
			return application.ErrInvalidProviderCall
		}

		detail, err := json.Marshal(map[string]string{
			"admin_id": input.AdminID.String(), "evidence": input.Evidence,
		})
		if err != nil {
			return fmt.Errorf("encode manual resolution evidence: %w", err)
		}
		result = tx.Exec(`
			INSERT INTO operation.operation_event
			  (id, operation_id, from_status, to_status, reason, detail)
			VALUES (?::uuid, ?::uuid, 'manual', 'manual', ?, ?::jsonb)
		`, uuid.NewString(), input.OperationID.String(), manualNotExecutedReason, string(detail))
		if result.Error != nil {
			return fmt.Errorf("record manual provider resolution: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return application.ErrProviderCallConflict
		}
		return nil
	})
}

// CheckManualNotExecuted is a read-only gate for a signal that arrived before
// the administrator command committed its decision.
func (s *Store) CheckManualNotExecuted(ctx context.Context, operationID uuid.UUID) error {
	if s == nil || s.db == nil {
		return ErrUnavailable
	}
	if operationID == uuid.Nil {
		return application.ErrInvalidProviderCall
	}
	var present int
	result := s.db.WithContext(ctx).Raw(`
		SELECT 1 FROM operation.operation_event AS e
		JOIN operation.operation AS o ON o.id = e.operation_id
		WHERE e.operation_id = ?::uuid AND o.status = 'manual'
		  AND e.to_status = 'manual' AND e.reason = ?
		  AND NOT e.is_delete AND NOT o.is_delete
		  AND NOT EXISTS (
		    SELECT 1 FROM operation.provider_call AS c
		    WHERE c.project_id = o.project_id AND c.operation_id = o.id AND NOT c.is_delete
		      AND (c.cost_micros > 0
		        OR c.action = 'submit' AND c.response_summary ->> 'state' = 'completed'
		        OR c.action = 'query' AND c.response_summary ->> 'state'
		           IN ('succeeded', 'failed', 'confirmed_not_exist')
		        OR c.action = 'cancel' AND c.response_summary ->> 'state' = 'cancelled')
		  )
		LIMIT 1
	`, operationID.String(), manualNotExecutedReason).Scan(&present)
	if result.Error != nil {
		return fmt.Errorf("check manual provider resolution: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return application.ErrManualResolutionUnverified
	}
	return nil
}

// BeginProviderCall persists an unknown attempt before the provider Activity is
// dispatched. The operation row lock serializes attempts across Worker instances.
func (s *Store) BeginProviderCall(ctx context.Context, input application.BeginProviderCallInput) error {
	if s == nil || s.db == nil {
		return ErrUnavailable
	}
	if err := input.Validate(); err != nil {
		return err
	}
	return taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		if err := s.requireWorker(tx, input.OperationID, true); err != nil {
			return err
		}
		var op struct {
			ProjectID             uuid.UUID
			Status                string
			ProviderRequestKey    *string
			ModelProfileVersionID *uuid.UUID
			PriceRuleVersionID    *uuid.UUID
			Region                *string
		}
		result := tx.Raw(`
			SELECT project_id, status, provider_request_key, model_profile_version_id,
			       price_rule_version_id, region
			FROM operation.operation
			WHERE id = ?::uuid AND NOT is_delete FOR UPDATE
		`, input.OperationID.String()).Scan(&op)
		if result.Error != nil {
			return fmt.Errorf("lock operation before provider call: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrNotFound
		}
		var previous []providerCallRow
		if err := tx.Raw(`
			SELECT id, create_time::text AS create_time, outcome, provider_task_id,
			       request_summary, request_key, model_profile_version_id,
			       price_rule_version_id, response_summary, usage, cost_micros
			FROM operation.provider_call
			WHERE project_id = ?::uuid AND operation_id = ?::uuid
			  AND action = ? AND attempt = ? AND NOT is_delete
		`, op.ProjectID.String(), input.OperationID.String(), input.Action, input.Attempt).Scan(&previous).Error; err != nil {
			return fmt.Errorf("read provider call replay: %w", err)
		}
		if len(previous) != 0 {
			if len(previous) != 1 || (input.ProviderTaskID != nil &&
				!sameOptionalString(previous[0].ProviderTaskID, input.ProviderTaskID)) ||
				callRequiresDispatch(previous[0].RequestSummary) != input.DispatchRequired {
				return application.ErrProviderCallConflict
			}
			if input.DispatchRequired && (op.ModelProfileVersionID == nil || op.PriceRuleVersionID == nil ||
				op.ProviderRequestKey == nil || !callHasDispatchIdentity(previous[0], application.ProviderDispatchIdentity{
				ProjectID: op.ProjectID, OperationID: input.OperationID, Action: input.Action, Attempt: input.Attempt,
				RequestKey: *op.ProviderRequestKey, ModelProfileVersionID: *op.ModelProfileVersionID,
				PriceRuleVersionID: *op.PriceRuleVersionID,
			})) {
				return application.ErrProviderCallConflict
			}
			return nil
		}
		if op.Status == "completed" || op.Status == "failed" || op.Status == "cancelled" ||
			(op.Status == "cancelling" && input.Action != "cancel") ||
			op.Status == "expired" || op.ModelProfileVersionID == nil || op.Region == nil ||
			op.PriceRuleVersionID == nil || op.ProviderRequestKey == nil || strings.TrimSpace(*op.ProviderRequestKey) == "" {
			return application.ErrInvalidProviderCall
		}
		if input.DispatchRequired {
			if op.Status != "submitting" {
				return application.ErrInvalidProviderCall
			}
			if err := validateNewDispatchAttempt(tx, application.ProviderDispatchIdentity{
				ProjectID: op.ProjectID, OperationID: input.OperationID, Action: input.Action, Attempt: input.Attempt,
				RequestKey: *op.ProviderRequestKey, ModelProfileVersionID: *op.ModelProfileVersionID,
				PriceRuleVersionID: *op.PriceRuleVersionID,
			}); err != nil {
				return err
			}
		}
		if input.Action == "cancel" {
			if op.Status != "cancelling" {
				return application.ErrInvalidProviderCall
			}
			var task struct{ ProviderTaskID *string }
			if err := tx.Raw(`
				SELECT detail ->> 'provider_task_id' AS provider_task_id
				FROM operation.operation_event
				WHERE operation_id = ?::uuid AND detail ? 'provider_task_id' AND NOT is_delete
				ORDER BY create_time DESC, id DESC LIMIT 1
			`, input.OperationID.String()).Scan(&task).Error; err != nil {
				return fmt.Errorf("read cancel provider task: %w", err)
			}
			if !sameOptionalString(task.ProviderTaskID, input.ProviderTaskID) {
				return application.ErrInvalidProviderCall
			}
		}
		var provider struct {
			ProviderKey    string
			AdapterKey     string
			SupportsCancel bool
		}
		result = tx.Raw(`
			SELECT p.key AS provider_key, p.adapter_key, v.supports_cancel
			FROM catalog.model_profile_version AS v
			JOIN catalog.model_profile AS m ON m.id = v.model_profile_id
			JOIN catalog.provider AS p ON p.id = m.provider_id
			WHERE v.id = ?::uuid AND NOT v.is_delete AND NOT m.is_delete AND NOT p.is_delete
		`, op.ModelProfileVersionID.String()).Scan(&provider)
		if result.Error != nil {
			return fmt.Errorf("read provider call model: %w", result.Error)
		}
		if result.RowsAffected != 1 || provider.ProviderKey == "" || provider.AdapterKey == "" {
			return application.ErrInvalidProviderCall
		}
		if input.Action == "cancel" && !provider.SupportsCancel {
			return application.ErrInvalidProviderCall
		}
		fields := map[string]any{
			"operation_id": input.OperationID.String(), "action": input.Action,
		}
		if input.DispatchRequired {
			fields["dispatch_contract"] = "v1"
		}
		summary, err := json.Marshal(fields)
		if err != nil {
			return fmt.Errorf("encode provider call summary: %w", err)
		}
		result = tx.Exec(`
			INSERT INTO operation.provider_call
			  (id, project_id, operation_id, attempt, action, provider_key,
			   provider_task_id, request_summary, outcome, region, request_key,
			   model_profile_version_id, price_rule_version_id)
			VALUES (?::uuid, ?::uuid, ?::uuid, ?, ?, ?, ?, ?::jsonb, 'unknown', ?, ?, ?::uuid, ?::uuid)
		`, uuid.NewString(), op.ProjectID.String(), input.OperationID.String(),
			input.Attempt, input.Action, provider.ProviderKey, input.ProviderTaskID,
			string(summary), *op.Region, *op.ProviderRequestKey,
			op.ModelProfileVersionID.String(), op.PriceRuleVersionID)
		if result.Error != nil {
			return fmt.Errorf("begin provider call: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return application.ErrProviderCallConflict
		}
		return nil
	})
}

// CompleteProviderCall prices conclusive normalized usage against the frozen
// price version. The operation lock serializes retries and duplicate queries.
func (s *Store) CompleteProviderCall(ctx context.Context, input application.CompleteProviderCallInput) error {
	if s == nil || s.db == nil {
		return ErrUnavailable
	}
	if err := input.Validate(); err != nil {
		return err
	}
	return taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		var op struct {
			ProjectID             uuid.UUID
			ProviderRequestKey    *string
			Status                string
			ModelProfileVersionID *uuid.UUID
			PriceRuleVersionID    *uuid.UUID
			Mode                  string
			Params                []byte
		}
		result := tx.Raw(`
			SELECT project_id, provider_request_key, status, model_profile_version_id, price_rule_version_id,
			       mode, params::text AS params FROM operation.operation
			WHERE id = ?::uuid AND NOT is_delete FOR UPDATE
		`, input.OperationID.String()).Scan(&op)
		if result.Error != nil {
			return fmt.Errorf("lock operation for provider result: %w", result.Error)
		}
		if result.RowsAffected != 1 || op.ModelProfileVersionID == nil || op.PriceRuleVersionID == nil {
			return ErrNotFound
		}
		var calls []providerCallRow
		if err := tx.Raw(`
			SELECT id, create_time::text AS create_time, outcome, provider_task_id,
			       request_summary, request_key, model_profile_version_id,
			       price_rule_version_id, dispatch_started_at, receipt,
			       response_summary, usage, cost_micros, procurement_cost_micros
			FROM operation.provider_call
			WHERE project_id = ?::uuid AND operation_id = ?::uuid
			  AND action = ? AND attempt = ? AND NOT is_delete
			FOR UPDATE
		`, op.ProjectID.String(), input.OperationID.String(), input.Action, input.Attempt).Scan(&calls).Error; err != nil {
			return fmt.Errorf("lock provider call result: %w", err)
		}
		if len(calls) != 1 {
			return application.ErrProviderCallConflict
		}
		call := calls[0]
		var receivedAt time.Time
		if input.Managed {
			identity := application.ProviderDispatchIdentity{ProjectID: op.ProjectID, OperationID: input.OperationID, ModelProfileVersionID: *op.ModelProfileVersionID, PriceRuleVersionID: *op.PriceRuleVersionID, Action: "submit", Attempt: 1}
			if op.ProviderRequestKey == nil {
				return application.ErrProviderCallConflict
			}
			identity.RequestKey = *op.ProviderRequestKey
			evidence, err := s.withDB(tx).ReadManagedResult(ctx, identity)
			if err != nil {
				return err
			}
			if evidence == nil || evidence.State != application.ManagedResultSucceeded {
				return application.ErrProviderCallConflict
			}
			if input.Action == "query" && (input.ProviderTaskID == nil || evidence.TaskID != *input.ProviderTaskID) {
				return application.ErrProviderCallConflict
			}
			if input.Action == "submit" && (evidence.TaskID != "" || !callHasDispatchIdentity(call, identity) || call.DispatchStartedAt == nil) {
				return application.ErrProviderCallConflict
			}
			if evidence.ReceivedAt != nil {
				receivedAt = *evidence.ReceivedAt
			}
			input.Usage, err = managedBillableUsage(tx, input.OperationID, *op.PriceRuleVersionID, evidence.Usage)
			if err != nil {
				return err
			}
		}
		if input.State == application.ProviderCallStateCompleted && !input.Managed {
			identity := input.Receipt.Identity
			if identity.ProjectID != op.ProjectID || op.ProviderRequestKey == nil ||
				identity.RequestKey != *op.ProviderRequestKey || identity.ModelProfileVersionID != *op.ModelProfileVersionID ||
				identity.PriceRuleVersionID != *op.PriceRuleVersionID || !callHasDispatchIdentity(call, identity) ||
				call.DispatchStartedAt == nil || call.ProviderTaskID != nil {
				return application.ErrProviderCallConflict
			}
		}
		if call.ProviderTaskID != nil && input.ProviderTaskID != nil && *call.ProviderTaskID != *input.ProviderTaskID {
			return application.ErrProviderCallConflict
		}
		if input.ProviderTaskID == nil {
			input.ProviderTaskID = call.ProviderTaskID
		}
		var adapter struct{ AdapterKey string }
		result = tx.Raw(`
			SELECT p.adapter_key
			FROM catalog.model_profile_version AS v
			JOIN catalog.model_profile AS m ON m.id = v.model_profile_id
			JOIN catalog.provider AS p ON p.id = m.provider_id
			WHERE v.id = ?::uuid
		`, op.ModelProfileVersionID.String()).Scan(&adapter)
		if result.Error != nil {
			return fmt.Errorf("read provider adapter for result: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return application.ErrInvalidProviderCall
		}
		// A remote rejection alone does not establish zero supplier cost.
		// Only the explicitly free mock protocol treats this state as final.
		if input.Action == "submit" && input.State == application.ProviderCallStateRejected && adapter.AdapterKey != "mock" {
			input.State, input.Outcome = application.ProviderCallStateUnknown, application.ProviderCallOutcomeUnknown
		}
		summary := map[string]string{"state": string(input.State)}
		if adapter.AdapterKey == "mock" && input.Action == "submit" && input.State == application.ProviderCallStateRejected {
			summary["price_contract"] = "mock_free"
		}
		if input.ErrorCode != "" && (input.State == application.ProviderCallStateUnknown || input.State == application.ProviderCallStateNotSubmitted || input.State == application.ProviderCallStateFailed) {
			summary["failure_code"] = application.SafeProviderFailureCode(input.ErrorCode, string(input.State))
			if input.ErrorCode == "provider_dispatch_cancelled" {
				summary["dispatch_cancelled"] = "true"
			}
		}
		if input.ProviderLogID != "" {
			summary["provider_request_id"] = input.ProviderLogID
		} else if len(call.ResponseSummary) > 0 {
			var previous struct {
				RequestID string `json:"provider_request_id"`
			}
			if err := json.Unmarshal(call.ResponseSummary, &previous); err != nil {
				return err
			}
			if previous.RequestID != "" {
				summary["provider_request_id"] = previous.RequestID
			}
		}
		var previousSummary map[string]json.RawMessage
		if len(call.ResponseSummary) > 0 && string(call.ResponseSummary) != "null" {
			if err := json.Unmarshal(call.ResponseSummary, &previousSummary); err != nil {
				return err
			}
		}
		observation := previousSummary["supplier_observation"]
		mergedSummary := make(map[string]any, len(summary)+1)
		for key, value := range summary {
			mergedSummary[key] = value
		}
		if len(observation) > 0 {
			mergedSummary["supplier_observation"] = observation
			if input.State == application.ProviderCallStateNotSubmitted {
				return application.ErrProviderCallConflict
			}
			if len(input.Usage) == 0 {
				input.Usage = call.Usage
			}
		}
		state, err := json.Marshal(mergedSummary)
		if err != nil {
			return fmt.Errorf("encode provider result state: %w", err)
		}
		var receipt []byte
		if input.Receipt != nil {
			receipt, err = json.Marshal(input.Receipt)
			if err != nil {
				return fmt.Errorf("encode provider receipt: %w", err)
			}
		}
		if len(previousSummary["state"]) != 0 {
			if call.Outcome == input.Outcome && jsonEqual(call.ResponseSummary, state) &&
				sameOptionalString(call.ProviderTaskID, input.ProviderTaskID) &&
				jsonEqual(call.Usage, input.Usage) && jsonEqual(call.Receipt, receipt) {
				return nil
			}
			if call.Outcome != application.ProviderCallOutcomeUnknown {
				return application.ErrProviderCallConflict
			}
			// Once a submit has a durable ambiguous response, only evidence
			// of the original accepted task or completed result can advance it.
			if input.Outcome == application.ProviderCallOutcomeUnknown || input.Action == "submit" && input.State != application.ProviderCallStateAccepted && input.State != application.ProviderCallStateCompleted {
				return application.ErrProviderCallConflict
			}
		}
		if callRequiresDispatch(call.RequestSummary) &&
			(op.Status == "completed" || op.Status == "failed" || op.Status == "cancelled" || op.Status == "expired") {
			return application.ErrProviderCallConflict
		}
		var cost, procurementCost *int64
		switch {
		case input.Action == "submit" && input.State == application.ProviderCallStateCompleted && !input.Managed:
			// Artifact completion proves execution, but synchronous pricing is a
			// later contract. Persist usage without inventing a zero charge.
		case input.Action == "submit" && (input.State == application.ProviderCallStateUnknown || input.State == application.ProviderCallStateRejected) && adapter.AdapterKey != "mock":
			// A remote error does not establish a zero charge.
		case adapter.AdapterKey == "mock":
			zero := int64(0)
			cost = &zero
		case input.Managed || input.Action == "query" && (input.State == application.ProviderCallStateSucceeded || input.State == application.ProviderCallStateFailed) ||
			input.Action == "cancel" && input.State == application.ProviderCallStateCancelled:
			var priced int64
			var procurement *int64
			var err error
			if len(observation) > 0 {
				var original supplierObservationRecord
				if json.Unmarshal(observation, &original) != nil || original.Original.Validate() != nil || original.Original.Identity.OperationID != input.OperationID || original.ModelVersionID != *op.ModelProfileVersionID || original.PriceVersionID != *op.PriceRuleVersionID {
					return application.ErrProviderCallConflict
				}
				if !receivedAt.IsZero() && !receivedAt.Equal(original.Original.ReceivedAt) {
					return application.ErrProviderCallConflict
				}
				route, routeErr := observedSupplierRoute(tx, original)
				if routeErr != nil {
					return routeErr
				}
				priced, procurement, err = priceProviderUsageAtRoute(tx, input.OperationID, &original.ModelVersionID, &original.PriceVersionID, original.Mode, original.Params, input.Usage, &original.DispatchStartedAt, original.Original.ReceivedAt, &route)
			} else {
				priced, procurement, err = priceProviderUsage(tx, input.OperationID, op.ModelProfileVersionID, op.PriceRuleVersionID, op.Mode, op.Params, input.Usage, call.DispatchStartedAt, receivedAt)
			}
			if err != nil {
				return err
			}
			var previous []providerCallRow
			if err := tx.Raw(`
				SELECT id, provider_task_id, usage, cost_micros FROM operation.provider_call
				WHERE project_id = ?::uuid AND operation_id = ?::uuid AND (create_time,id) < (?::timestamptz,?::uuid)
				  AND action IN ('query', 'cancel')
				  AND (response_summary ->> 'state' IN ('succeeded', 'failed', 'cancelled') OR response_summary#>>'{supplier_observation,original,state}'='succeeded')
				  AND cost_micros IS NOT NULL AND NOT is_delete
			`, op.ProjectID.String(), input.OperationID.String(), call.CreateTime, call.ID.String()).Scan(&previous).Error; err != nil {
				return fmt.Errorf("read prior provider charge: %w", err)
			}
			if len(previous) != 0 {
				for _, charged := range previous {
					if !sameOptionalString(charged.ProviderTaskID, input.ProviderTaskID) ||
						!jsonEqual(charged.Usage, input.Usage) {
						return application.ErrProviderCallConflict
					}
				}
				priced = 0
				if procurement != nil {
					zero := int64(0)
					procurement = &zero
				}
			}
			cost, procurementCost = &priced, procurement
		default:
			zero := int64(0)
			cost = &zero
		}
		// A later archive/transfer failure cannot revoke an already established
		// supplier charge. Only matching conclusive pricing can extend these facts.
		if len(observation) > 0 {
			if call.CostMicros != nil {
				if input.Managed && cost != nil && *cost != *call.CostMicros {
					return application.ErrProviderCallConflict
				}
				cost = call.CostMicros
			}
			if call.ProcurementCostMicros != nil {
				if input.Managed && procurementCost != nil && *procurementCost != *call.ProcurementCostMicros {
					return application.ErrProviderCallConflict
				}
				procurementCost = call.ProcurementCostMicros
			}
		}
		result = tx.Table("operation.provider_call").
			Where("project_id = ?::uuid AND id = ?::uuid AND create_time = ?::timestamptz AND NOT is_delete",
				op.ProjectID.String(), call.ID.String(), call.CreateTime).
			Updates(map[string]any{
				"outcome":                 string(input.Outcome),
				"provider_task_id":        input.ProviderTaskID,
				"response_summary":        nullableJSONB(state),
				"http_status":             gorm.Expr("COALESCE(NULLIF(?,0),http_status)", input.HTTPStatus),
				"usage":                   nullableJSONB(input.Usage),
				"cost_micros":             cost,
				"procurement_cost_micros": procurementCost,
				"receipt":                 nullableJSONB(receipt),
				"update_time":             gorm.Expr("now()"),
			})
		if result.Error != nil {
			return fmt.Errorf("complete provider call: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return application.ErrProviderCallConflict
		}
		return nil
	})
}

func priceProviderUsage(tx *gorm.DB, operationID uuid.UUID, modelVersionID, priceID *uuid.UUID,
	mode string, params, rawUsage []byte, startedAt *time.Time, receivedAt time.Time,
) (int64, *int64, error) {
	return priceProviderUsageAtRoute(tx, operationID, modelVersionID, priceID, mode, params, rawUsage, startedAt, receivedAt, nil)
}

type providerUsageRoute struct{ ProcurementID, VersionID uuid.UUID }

func priceProviderUsageAtRoute(tx *gorm.DB, operationID uuid.UUID, modelVersionID, priceID *uuid.UUID,
	mode string, params, rawUsage []byte, startedAt *time.Time, receivedAt time.Time, frozenRoute *providerUsageRoute,
) (int64, *int64, error) {
	if len(rawUsage) == 0 || modelVersionID == nil || priceID == nil {
		return 0, nil, application.ErrProviderCostUnknown
	}
	usage, err := application.ParseBillableUsage(rawUsage)
	if err != nil {
		return 0, nil, fmt.Errorf("parse provider usage: %w", err)
	}
	price, err := readFrozenUsagePrice(tx, *modelVersionID, *priceID)
	if err != nil {
		return 0, nil, err
	}
	var frozenParams struct {
		Resolution string `json:"resolution"`
		Size       string `json:"size"`
	}
	if err := json.Unmarshal(params, &frozenParams); err != nil {
		return 0, nil, fmt.Errorf("decode frozen provider params: %w", err)
	}
	if frozenParams.Resolution == "" {
		frozenParams.Resolution = frozenParams.Size
	}
	var dispatchedAt time.Time
	if startedAt != nil {
		dispatchedAt = *startedAt
	}
	amount, err := application.CalculateActualCostDuring(price, usage, mode, frozenParams.Resolution, dispatchedAt, receivedAt)
	if err != nil {
		return 0, nil, fmt.Errorf("price provider usage: %w: %w", application.ErrProviderCostUnknown, err)
	}
	procurementID, err := price.ProcurementVersion()
	if err != nil {
		return 0, nil, err
	}
	actualModelVersion := *modelVersionID
	var route providerUsageRoute
	if frozenRoute != nil {
		route = *frozenRoute
	} else if err := tx.Raw(`SELECT COALESCE(retry.procurement_price_id,d.procurement_price_id) AS procurement_id,r.model_version_id AS version_id FROM operation.route_delivery d LEFT JOIN operation.route_retry retry ON retry.operation_id=d.operation_id JOIN catalog.model_release r ON r.id=COALESCE(retry.release_id,d.release_id) WHERE d.operation_id=?`, operationID).Scan(&route).Error; err != nil {
		return 0, nil, err
	}
	if route.ProcurementID != uuid.Nil {
		procurementID, actualModelVersion = route.ProcurementID, route.VersionID
	}
	if procurementID == uuid.Nil {
		return amount, nil, nil
	}
	procurement, err := readFrozenUsagePrice(tx, actualModelVersion, procurementID)
	if err != nil {
		return 0, nil, err
	}
	cost, err := application.CalculateActualCostDuring(procurement, usage, mode, frozenParams.Resolution, dispatchedAt, receivedAt)
	if err != nil {
		// A missing procurement fact does not invalidate a conclusive sale.
		return amount, nil, nil
	}
	return amount, &cost, nil
}

func readFrozenUsagePrice(tx *gorm.DB, modelVersionID, priceID uuid.UUID) (catalogdomain.PriceRuleVersion, error) {
	var price catalogdomain.PriceRuleVersion
	result := tx.Raw(`
		SELECT p.id, p.model_profile_id AS model_id, p.version_no, p.unit,
		       p.rule, p.currency, p.fx_rate_to_cny::text AS fx_rate_to_cny,
		       p.effective_from
		FROM catalog.price_rule_version AS p
		JOIN catalog.model_profile_version AS v ON v.model_profile_id = p.model_profile_id
		WHERE p.id = ?::uuid AND v.id = ?::uuid
	`, priceID, modelVersionID).Scan(&price)
	if result.Error != nil {
		return price, fmt.Errorf("read frozen provider price: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return price, application.ErrProviderCostUnknown
	}
	return price, nil
}

// LoadProviderCost reads the usage-rated sales amount from conclusive calls.
// The finalizer repeats this read under its terminal lock.
func (s *Store) LoadProviderCost(ctx context.Context, operationID uuid.UUID) (application.ProviderCost, error) {
	if s == nil || s.db == nil {
		return application.ProviderCost{}, ErrUnavailable
	}
	var cost application.ProviderCost
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		var err error
		cost, err = s.ProviderCostInTransaction(ctx, tx, operationID)
		return err
	})
	return cost, err
}

// ProviderCostInTransaction is called under the finalizer's operation row lock.
func (s *Store) ProviderCostInTransaction(ctx context.Context, tx *gorm.DB, operationID uuid.UUID) (application.ProviderCost, error) {
	if s == nil || s.db == nil || tx == nil || operationID == uuid.Nil {
		return application.ProviderCost{}, application.ErrInvalidProviderCall
	}
	var op providerCostOperation
	result := tx.WithContext(ctx).Raw(`
		SELECT project_id, status, reused_from_id FROM operation.operation
		WHERE id = ?::uuid AND NOT is_delete FOR UPDATE
	`, operationID.String()).Scan(&op)
	if result.Error != nil {
		return application.ProviderCost{}, fmt.Errorf("lock provider cost operation: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return application.ProviderCost{}, ErrNotFound
	}
	return readProviderCost(ctx, tx, operationID, op)
}

type providerCostOperation struct {
	ProjectID    uuid.UUID
	Status       string
	ReusedFromID *uuid.UUID
}

// readProviderCost is also used on historical zero releases in an authorized
// read snapshot. It never writes or acquires an execution lock itself.
func readProviderCost(ctx context.Context, tx *gorm.DB, operationID uuid.UUID, op providerCostOperation) (application.ProviderCost, error) {
	var calls []struct {
		Action         string
		Outcome        application.ProviderCallOutcome
		State          application.ProviderCallState
		MockFree       bool
		CoveredRead    bool
		CostMicros     *int64
		ProviderTaskID *string
	}
	if err := tx.WithContext(ctx).Raw(`
		SELECT c.action, c.outcome, COALESCE(c.response_summary ->> 'state', '') AS state,
               c.response_summary->>'price_contract'='mock_free' AS mock_free,
               c.cost_micros, c.provider_task_id,
               c.action='query' AND c.outcome='unknown' AND c.cost_micros IS NULL
               AND COALESCE(c.response_summary->>'state','') IN ('','unknown') AND EXISTS (
                 SELECT 1 FROM operation.operation o
                 JOIN operation.provider_call s ON s.operation_id=o.id AND s.project_id=o.project_id
                   AND s.action='submit' AND s.attempt=1 AND NOT s.is_delete
                 JOIN operation.provider_result pr ON pr.operation_id=o.id
                 JOIN operation.provider_call terminal ON terminal.operation_id=o.id AND terminal.project_id=o.project_id
                   AND terminal.action='query' AND terminal.outcome='ok' AND NOT terminal.is_delete
                   AND terminal.response_summary->>'state'='succeeded' AND terminal.cost_micros>=0
                 WHERE o.id=c.operation_id AND NOT o.is_delete
                   AND s.dispatch_started_at IS NOT NULL AND s.request_summary->>'dispatch_contract'='v1'
                   AND s.outcome='ok' AND s.response_summary->>'state'='accepted' AND s.cost_micros=0
                   AND s.request_key=o.provider_request_key AND c.request_key=s.request_key AND terminal.request_key=s.request_key
                   AND s.model_profile_version_id=o.model_profile_version_id
                   AND c.model_profile_version_id=s.model_profile_version_id AND terminal.model_profile_version_id=s.model_profile_version_id
                   AND s.price_rule_version_id=o.price_rule_version_id
                   AND c.price_rule_version_id=s.price_rule_version_id AND terminal.price_rule_version_id=s.price_rule_version_id
                   AND c.provider_task_id=s.provider_task_id AND terminal.provider_task_id=s.provider_task_id
                   AND s.provider_task_id<>'' AND terminal.attempt>c.attempt AND terminal.create_time>=c.create_time
                   AND pr.result->>'state'='succeeded' AND pr.result->>'task_id'=s.provider_task_id
                   AND pr.result->'identity'->>'operation_id'=o.id::text AND pr.result->'identity'->>'project_id'=o.project_id::text
                   AND pr.result->'identity'->>'request_key'=s.request_key
                   AND pr.result->'identity'->>'model_profile_version_id'=s.model_profile_version_id::text
                   AND pr.result->'identity'->>'price_rule_version_id'=s.price_rule_version_id::text
                   AND pr.result->'identity'->>'action'='submit' AND pr.result->'identity'->>'attempt'='1'
               ) AS covered_read
        FROM operation.provider_call c
        WHERE c.project_id = ?::uuid AND c.operation_id = ?::uuid AND NOT c.is_delete
        ORDER BY c.create_time, c.attempt
	`, op.ProjectID.String(), operationID.String()).Scan(&calls).Error; err != nil {
		return application.ProviderCost{}, fmt.Errorf("read provider charge evidence: %w", err)
	}
	cost := application.ProviderCost{}
	var unknownCost bool
	var unknownSubmission, acceptedSubmission, conclusiveResolution, completedSubmission bool
	for _, call := range calls {
		if call.Action == "submit" {
			cost.HasSubmission = true
			unknownSubmission = unknownSubmission || call.Outcome == application.ProviderCallOutcomeUnknown || call.Outcome == application.ProviderCallOutcomeTimeout || (call.State == application.ProviderCallStateRejected && !call.MockFree)
			acceptedSubmission = acceptedSubmission || call.State == application.ProviderCallStateAccepted
			completedSubmission = completedSubmission || call.State == application.ProviderCallStateCompleted
		}
		if (call.Action == "query" || call.Action == "cancel") &&
			providerCallEstablishesCharge(call.Action, string(call.State)) {
			conclusiveResolution = true
		}
		if call.CostMicros == nil {
			// A later trusted terminal result can establish the original task's
			// charge after an interrupted read. It cannot resolve another task,
			// a later read, an unknown submit, or an uncertain cancellation.
			if call.CoveredRead {
				continue
			}
			if call.Action != "submit" || call.State != application.ProviderCallStateUnknown && call.State != application.ProviderCallStateRejected {
				unknownCost = true
			}
			continue
		}
		if *call.CostMicros < 0 || cost.ActualCostMicros > math.MaxInt64-*call.CostMicros {
			return application.ProviderCost{}, application.ErrProviderCallConflict
		}
		cost.ActualCostMicros += *call.CostMicros
	}
	var managedCompletion bool
	if completedSubmission {
		if op.Status == "manual" {
			return application.ProviderCost{}, application.ErrManualResolutionUnverified
		}
		if err := tx.Raw(`SELECT EXISTS(SELECT 1 FROM operation.provider_result WHERE operation_id=? AND result->>'state'='succeeded')`, operationID).Scan(&managedCompletion).Error; err != nil {
			return application.ProviderCost{}, err
		}
	}
	if completedSubmission && (unknownCost || !managedCompletion) {
		if op.Status == "manual" {
			return application.ProviderCost{}, application.ErrManualResolutionUnverified
		}
		return application.ProviderCost{}, application.ErrProviderCostUnknown
	}
	if !cost.HasSubmission {
		if len(calls) == 0 && (op.Status == "confirmed" || op.Status == "submitting" ||
			op.Status == "cancelling" || op.ReusedFromID != nil) {
			return cost, nil
		}
		return application.ProviderCost{}, application.ErrProviderCostUnknown
	}
	if unknownCost || (unknownSubmission || acceptedSubmission) && !conclusiveResolution {
		if op.Status == "manual" || op.Status == "failed" || op.Status == "cancelled" || op.Status == "completed" {
			var present int
			result := tx.WithContext(ctx).Raw(`
				SELECT 1 FROM operation.operation_event
				WHERE operation_id = ?::uuid AND to_status = 'manual'
				  AND reason = ? AND NOT is_delete LIMIT 1
			`, operationID.String(), manualNotExecutedReason).Scan(&present)
			if result.Error != nil {
				return application.ProviderCost{}, fmt.Errorf("read manual charge evidence: %w", result.Error)
			}
			if result.RowsAffected == 1 && cost.ActualCostMicros == 0 && !conclusiveResolution {
				cost.ManualNotExecuted = true
				return cost, nil
			}
			return application.ProviderCost{}, application.ErrManualResolutionUnverified
		}
		return application.ProviderCost{}, application.ErrProviderCostUnknown
	}
	return cost, nil
}

func providerCallEstablishesCharge(action, state string) bool {
	switch action {
	case "submit":
		return state == "not_submitted"
	case "query":
		return state == "succeeded" || state == "failed" || state == "confirmed_not_exist"
	case "cancel":
		return state == "cancelled"
	default:
		return false
	}
}

func sameOptionalString(a, b *string) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}

func jsonEqual(a, b []byte) bool {
	if len(a) == 0 && len(b) == 0 {
		return true
	}
	var left, right any
	return json.Unmarshal(a, &left) == nil && json.Unmarshal(b, &right) == nil &&
		reflect.DeepEqual(left, right)
}

func managedBillableUsage(tx *gorm.DB, operationID, priceID uuid.UUID, raw []byte) (json.RawMessage, error) {
	var price struct {
		Unit string
		Rule []byte
	}
	if err := tx.Raw(`SELECT unit,rule::text AS rule FROM catalog.price_rule_version WHERE id=?`, priceID).Scan(&price).Error; err != nil {
		return nil, err
	}
	keys := map[string][]string{"per_request": {"billable_requests"}, "per_image": {"output_count"}, "per_second": {"billed_duration_ms"}, "per_1k_tokens": {"input_tokens", "output_tokens"}, "per_1k_chars": {"character_count"}}[price.Unit]
	var fields map[string]json.RawMessage
	if json.Unmarshal(price.Rule, &fields) != nil {
		return nil, application.ErrProviderCostUnknown
	}
	var strategy string
	if raw := fields["pricing_strategy"]; raw != nil && json.Unmarshal(raw, &strategy) != nil {
		return nil, application.ErrProviderCostUnknown
	}
	if strategy == catalogdomain.PricingOriginalDurationV1 {
		if price.Unit != string(catalogdomain.PricePerSecond) {
			return nil, application.ErrProviderCostUnknown
		}
		keys = []string{"original_duration_seconds"}
	}
	var original map[string]json.RawMessage
	if len(keys) == 0 || json.Unmarshal(raw, &original) != nil {
		return nil, application.ErrProviderCostUnknown
	}
	selected := map[string]json.RawMessage{}
	for _, key := range keys {
		value, ok := original[key]
		if !ok {
			return nil, application.ErrProviderCostUnknown
		}
		selected[key] = value
	}
	if fields["cached_input_micros_per_1k"] != nil {
		value, ok := original["cached_input_tokens"]
		if !ok {
			return nil, application.ErrProviderCostUnknown
		}
		selected["cached_input_tokens"] = value
	}
	if fields["reference_scope"] != nil {
		var frozen struct{ Count *int64 }
		if err := tx.Raw(`SELECT (quote_detail->>'reference_image_count')::bigint AS count FROM operation.operation WHERE id=?`, operationID).Scan(&frozen).Error; err != nil {
			return nil, err
		}
		var count int64
		if err := tx.Raw(`SELECT count(*) FROM operation.operation_input WHERE operation_id=? AND media_asset_id IS NOT NULL AND NOT is_delete`, operationID).Scan(&count).Error; err != nil {
			return nil, err
		}
		if frozen.Count == nil || *frozen.Count != count {
			return nil, application.ErrProviderCostUnknown
		}
		value, _ := json.Marshal(count)
		selected["reference_image_count"] = value
	}
	return json.Marshal(selected)
}
