package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

const workflowControlTopic = "glowloom.workflow.control_requested"
const controlAuditTopic = "glowloom.audit.recorded"

// RequestWorkflowControl atomically persists one authorized intent and its receipt.
// Lifecycle and settlement remain owned by the workflow after signal delivery.
func (s *Store) RequestWorkflowControl(ctx context.Context, actor identityapp.Principal, input application.WorkflowControlInput) (application.WorkflowControlResult, error) {
	var result application.WorkflowControlResult
	if s == nil || s.db == nil {
		return result, ErrUnavailable
	}
	if err := input.Validate(); err != nil {
		return result, err
	}
	requestID := uuid.MustParse(input.RequestID)
	sum := sha256.Sum256([]byte("workflow-control:" + actor.OrgID.String() + ":" + input.ProjectID.String() + ":" + input.TargetType + ":" + input.TargetID.String() + ":" + input.Action))
	hash := hex.EncodeToString(sum[:])
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requirePublicProject(tx, actor, input.ProjectID, true); err != nil {
			return err
		}
		if err := lockQuoteRequest(tx, actor, requestID); err != nil {
			return err
		}
		var previous struct {
			RequestHash  string
			ResponseBody platformdb.JSONB
		}
		read := tx.Table("infra.idempotency_record").
			Select("request_hash, response_body").
			Where("actor_id = ? AND idem_key = ? AND NOT is_delete", actor.ID, input.RequestID).
			Scan(&previous)
		if read.Error != nil {
			return fmt.Errorf("read workflow control receipt: %w", read.Error)
		}
		if input.TargetType == "operation" {
			if err := requireAgentOperationOwner(tx, actor, input.ProjectID, input.TargetID); err != nil {
				return err
			}
		}
		if read.RowsAffected == 1 {
			if previous.RequestHash != hash {
				return application.ErrWorkflowControlKeyReused
			}
			if err := json.Unmarshal(previous.ResponseBody, &result); err != nil {
				return fmt.Errorf("decode workflow control receipt: %w", err)
			}
			return nil
		}
		target, err := s.lockControlTarget(tx, input)
		if err != nil {
			return err
		}
		if target.deliveryReady {
			result = application.WorkflowControlResult{RequestID: requestID, TargetID: input.TargetID, TargetType: input.TargetType, Action: input.Action, Accepted: false}
			body, err := json.Marshal(result)
			if err != nil {
				return err
			}
			return tx.Table("infra.idempotency_record").Create(map[string]any{
				"id":            uuid.New(),
				"actor_id":      actor.ID,
				"idem_key":      input.RequestID,
				"request_hash":  hash,
				"status_code":   202,
				"response_body": platformdb.JSONB(body),
				"expires_at":    gorm.Expr("now() + interval '24 hours'"),
			}).Error
		}
		status := target.status

		now := time.Now().UTC()
		eventID := uuid.New()
		result = application.WorkflowControlResult{RequestID: requestID, EventID: eventID, TargetID: input.TargetID, TargetType: input.TargetType, Action: input.Action, Accepted: true}
		payload, err := json.Marshal(map[string]any{"event_id": eventID, "event_type": workflowControlTopic, "occurred_at": now, "org_id": actor.OrgID, "project_id": input.ProjectID,
			"actor": map[string]any{"kind": "user", "id": actor.ID}, "aggregate": map[string]any{"type": input.TargetType, "id": input.TargetID}, "data": map[string]any{"action": input.Action, "request_id": requestID}})
		if err != nil {
			return fmt.Errorf("encode workflow control: %w", err)
		}
		if err := tx.Table("infra.outbox").Create(map[string]any{
			"id":            eventID,
			"topic":         workflowControlTopic,
			"partition_key": input.ProjectID.String(),
			"payload":       platformdb.JSONB(payload),
		}).Error; err != nil {
			return fmt.Errorf("persist workflow control: %w", err)
		}
		if input.TargetType == "operation" {
			detail := platformdb.JSONB("{}")
			reason := "user_cancel_requested"
			if input.Action == "recover" {
				reason = "user_recover_requested"
				anchor, err := json.Marshal(map[string]any{"event_id": eventID, "request_id": requestID, "actor_id": actor.ID, "session_id": actor.SessionID, "credential_epoch": actor.CredentialEpoch, "scope_id": actor.ScopeID})
				if err != nil {
					return fmt.Errorf("encode original recovery authority: %w", err)
				}
				detail = platformdb.JSONB(anchor)
			}
			if err := tx.Table("operation.operation_event").Create(map[string]any{
				"id":           uuid.New(),
				"operation_id": input.TargetID,
				"from_status":  status,
				"to_status":    status,
				"reason":       reason,
				"detail":       detail,
			}).Error; err != nil {
				return fmt.Errorf("record task cancel intent: %w", err)
			}
		}
		auditID := uuid.New()
		action := input.TargetType + "." + input.Action + "_requested"
		audit, err := json.Marshal(map[string]any{"event_id": auditID, "event_type": controlAuditTopic, "occurred_at": now, "org_id": actor.OrgID, "project_id": input.ProjectID,
			"actor": map[string]any{"kind": "user", "id": actor.ID}, "aggregate": map[string]any{"type": "audit", "id": auditID}, "data": map[string]any{"action": action, "object": map[string]any{"type": input.TargetType, "id": input.TargetID}, "request_id": input.RequestID, "after": map[string]any{"status": status}}})
		if err != nil {
			return fmt.Errorf("encode control audit: %w", err)
		}
		if err := tx.Table("infra.outbox").Create(map[string]any{
			"id":            auditID,
			"topic":         controlAuditTopic,
			"partition_key": input.ProjectID.String(),
			"payload":       platformdb.JSONB(audit),
		}).Error; err != nil {
			return fmt.Errorf("persist control audit: %w", err)
		}
		body, err := json.Marshal(result)
		if err != nil {
			return err
		}
		if err := tx.Table("infra.idempotency_record").Create(map[string]any{
			"id":            uuid.New(),
			"actor_id":      actor.ID,
			"idem_key":      input.RequestID,
			"request_hash":  hash,
			"status_code":   202,
			"response_body": platformdb.JSONB(body),
			"expires_at":    gorm.Expr("now() + interval '24 hours'"),
		}).Error; err != nil {
			return fmt.Errorf("persist workflow control receipt: %w", err)
		}
		return taskruntime.EnqueueReference(ctx, tx, "operation.control", eventID.String(), now, application.WorkflowControlDelivery{EventID: eventID, ActorID: actor.ID, OrgID: actor.OrgID, ProjectID: input.ProjectID, RequestID: requestID, TargetID: input.TargetID, TargetType: input.TargetType, Action: input.Action})
	})
	return result, err
}

type lockedControlTarget struct {
	status        string
	deliveryReady bool
}

func (s *Store) lockControlTarget(tx *gorm.DB, input application.WorkflowControlInput) (lockedControlTarget, error) {
	var row struct {
		Status            string
		PausedReason      *string
		CancelRequestedAt *time.Time
		SupportsCancel    bool
	}
	var read *gorm.DB
	if input.TargetType == "operation" {
		read = tx.Table("operation.operation AS o").
			Select("o.status, COALESCE(v.supports_cancel, false) AS supports_cancel").
			Joins("LEFT JOIN catalog.model_profile_version AS v ON v.id = o.model_profile_version_id").
			Joins("LEFT JOIN catalog.model_profile AS m ON m.id = v.model_profile_id").
			Joins("LEFT JOIN catalog.provider AS p ON p.id = m.provider_id").
			Where("o.id = ? AND o.project_id = ? AND NOT o.is_delete", input.TargetID, input.ProjectID).
			Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "o"}}).
			Scan(&row)
	} else {
		read = tx.Table("operation.batch").
			Select("status, paused_reason, cancel_requested_at").
			Where("id = ? AND project_id = ? AND NOT is_delete", input.TargetID, input.ProjectID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&row)
	}
	if read.Error != nil {
		return lockedControlTarget{}, fmt.Errorf("lock workflow control target: %w", read.Error)
	}
	if read.RowsAffected != 1 {
		return lockedControlTarget{}, application.ErrPublicNotFound
	}
	target := lockedControlTarget{status: row.Status}
	switch {
	case input.TargetType == "operation" && input.Action == "recover":
		outcome, err := s.readBillingOutcome(tx, input.ProjectID, input.TargetID, domain.Status(row.Status), nil)
		if err != nil {
			return lockedControlTarget{}, err
		}
		if domain.Status(row.Status).IsTerminal() && outcome.ReconciliationRequired {
			return lockedControlTarget{}, application.ErrWorkflowControlConflict
		}
		target.deliveryReady = outcome.DeliveryState == "ready"
		if domain.Status(row.Status).IsTerminal() && !target.deliveryReady {
			allowed, err := originalDeliveryAllowed(tx, input.ProjectID, input.TargetID, outcome)
			if err != nil {
				return lockedControlTarget{}, err
			}
			if !allowed {
				return lockedControlTarget{}, application.ErrWorkflowControlConflict
			}
		}
		if !target.deliveryReady && outcome.DeliveryState != "recoverable" {
			return lockedControlTarget{}, application.ErrWorkflowControlConflict
		}
	case input.TargetType == "operation":
		if row.Status != string(domain.StatusConfirmed) && (row.Status != string(domain.StatusSubmitted) || !row.SupportsCancel) {
			return lockedControlTarget{}, application.ErrWorkflowControlConflict
		}
	case input.Action == "cancel":
		if row.Status != string(domain.BatchStatusConfirmed) && row.Status != string(domain.BatchStatusRunning) {
			return lockedControlTarget{}, application.ErrWorkflowControlConflict
		}
	case row.Status != string(domain.BatchStatusRunning) || row.PausedReason == nil || row.CancelRequestedAt != nil:
		return lockedControlTarget{}, application.ErrWorkflowControlConflict
	}
	return target, nil
}

var _ application.WorkflowControlStore = (*Store)(nil)
