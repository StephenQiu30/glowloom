package postgres

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

var originalDeliveryStates = [...]domain.Status{domain.StatusFailed, domain.StatusCancelled, domain.StatusCompleted}

// originalDeliveryAllowed uses payment already read in the caller's transaction.
func originalDeliveryAllowed(tx *gorm.DB, projectID, id uuid.UUID, outcome application.BillingOutcome) (bool, error) {
	if !originalDeliveryPaid(outcome) {
		return false, nil
	}
	return readOriginalDeliveryEvidence(tx, projectID, id)
}

func originalDeliveryPaid(outcome application.BillingOutcome) bool {
	return outcome.ChargeState == "settled" && !outcome.ReconciliationRequired && outcome.ChargedMicros != nil && *outcome.ChargedMicros > 0
}

// readOriginalDeliveryEvidence verifies the frozen original dispatch and outputs.
func readOriginalDeliveryEvidence(tx *gorm.DB, projectID, id uuid.UUID) (bool, error) {
	var found int
	read := tx.Table("operation.operation o").
		Select("1").
		Joins("JOIN operation.provider_result pr ON pr.operation_id = o.id AND pr.result->>'state' = 'succeeded'").
		Joins("JOIN catalog.model_profile_version v ON v.id = o.model_profile_version_id AND v.moderation = 'provider'").
		Where("o.id = ? AND o.project_id = ? AND o.status IN ? AND NOT o.is_delete", id, projectID, originalDeliveryStates[:]).
		Where("EXISTS(SELECT 1 FROM operation.provider_call c WHERE c.operation_id=o.id AND c.project_id=o.project_id AND c.action='submit' AND c.attempt=1 AND c.dispatch_started_at IS NOT NULL AND c.request_key=o.provider_request_key AND c.model_profile_version_id=o.model_profile_version_id AND c.price_rule_version_id=o.price_rule_version_id AND c.request_summary->>'dispatch_contract'='v1' AND NOT c.is_delete)").
		Where("NOT EXISTS(SELECT 1 FROM operation.operation_output ot WHERE ot.operation_id=o.id AND ot.project_id=o.project_id AND (ot.is_delete OR ot.moderation_status='rejected'))").
		Scan(&found)
	return read.Error == nil && read.RowsAffected == 1, read.Error
}

// OriginalDeliveryRecoveryRequired distinguishes a terminal archive from a
// signal to an existing execution. Only the archive uses the recovery actor.
func (s *Store) OriginalDeliveryRecoveryRequired(ctx context.Context, d application.WorkflowControlDelivery) (bool, error) {
	if s == nil || s.db == nil {
		return false, ErrUnavailable
	}
	var terminal bool
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		var status domain.Status
		if err := tx.Table("operation.operation").
			Select("status").
			Where("id = ? AND project_id = ? AND NOT is_delete", d.TargetID, d.ProjectID).
			Scan(&status).Error; err != nil {
			return err
		}
		terminal = status.IsTerminal()
		if !terminal {
			return s.requireWorker(tx, d.TargetID, true)
		}
		_, err := s.lockOriginalDelivery(tx, d)
		return err
	})
	return terminal, err
}

// AuthorizeOriginalDelivery returns the project of the locked source after
// rechecking the accepted request, live requester and settlement in the writer's transaction.
func (s *Store) AuthorizeOriginalDelivery(tx *gorm.DB, d application.WorkflowControlDelivery) (uuid.UUID, error) {
	if tx == nil || tx.Statement == nil {
		return uuid.Nil, ErrUnavailable
	}
	if _, ok := tx.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return uuid.Nil, ErrUnavailable
	}
	source, err := s.lockOriginalDelivery(tx, d)
	return source.ProjectID, err
}

type originalDeliverySource struct {
	application.ProviderDispatchIdentity `gorm:"embedded"`
	Capability                           string
	Status                               domain.Status
}

func (s *Store) lockOriginalDelivery(tx *gorm.DB, d application.WorkflowControlDelivery) (originalDeliverySource, error) {
	if d.TargetType != application.WorkflowTargetOperation || d.Action != application.WorkflowActionRecover {
		return originalDeliverySource{}, application.ErrInvalidWorkflowControl
	}
	if err := s.requireRecoveryRequester(tx, d); err != nil {
		return originalDeliverySource{}, err
	}
	var source originalDeliverySource
	locked := tx.Table("operation.operation").
		Select("project_id, id AS operation_id, model_profile_version_id, price_rule_version_id, provider_request_key AS request_key, 1 AS attempt, 'submit' AS action, capability, status").
		Where("id = ? AND project_id = ? AND NOT is_delete", d.TargetID, d.ProjectID).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&source)
	if locked.Error != nil {
		return originalDeliverySource{}, locked.Error
	}
	if locked.RowsAffected != 1 {
		return originalDeliverySource{}, application.ErrWorkflowControlConflict
	}
	allowed, err := readOriginalDeliveryEvidence(tx, source.ProjectID, source.OperationID)
	if err != nil {
		return originalDeliverySource{}, err
	}
	if !allowed {
		return originalDeliverySource{}, application.ErrWorkflowControlConflict
	}
	outcome, err := s.readBillingOutcome(tx, source.ProjectID, source.OperationID, source.Status, nil)
	if err != nil {
		return originalDeliverySource{}, err
	}
	if !originalDeliveryPaid(outcome) {
		return originalDeliverySource{}, application.ErrWorkflowControlConflict
	}
	return source, nil
}

// The event is the durable accepted intent, independent of HTTP idempotency
// record retention. Never reconstruct a session for a legacy unbound intent.
func (s *Store) requireRecoveryRequester(tx *gorm.DB, d application.WorkflowControlDelivery) error {
	var actor identity.Principal
	r := tx.Table("operation.operation_event").
		Select("(detail->>'session_id')::uuid AS session_id, (detail->>'scope_id')::uuid AS scope_id, (detail->>'credential_epoch')::bigint AS credential_epoch").
		Where("operation_id = ? AND reason = ? AND detail->>'event_id' = ? AND detail->>'request_id' = ? AND detail->>'actor_id' = ? AND NOT is_delete",
			d.TargetID, "user_recover_requested", d.EventID.String(), d.RequestID.String(), d.ActorID.String()).
		Scan(&actor)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return application.ErrInvalidWorkflowControl
	}
	actor.ID, actor.OrgID = d.ActorID, d.OrgID
	if err := s.requirePublicProject(tx, actor, d.ProjectID, true); err != nil {
		if errors.Is(err, identity.ErrForbidden) || errors.Is(err, identity.ErrSessionInvalid) || errors.Is(err, application.ErrPublicNotFound) {
			return application.ErrExecutionAuthorityRevoked
		}
		return err
	}
	if err := requireAgentOperationOwner(tx, actor, d.ProjectID, d.TargetID); err != nil {
		if errors.Is(err, application.ErrPublicNotFound) {
			return application.ErrExecutionAuthorityRevoked
		}
		return err
	}
	return nil
}

// OriginalDeliveryIdentity returns the frozen identity only after the same
// request-bound checks used by each archive writer.
func (s *Store) OriginalDeliveryIdentity(ctx context.Context, d application.WorkflowControlDelivery) (application.ProviderDispatchIdentity, error) {
	var i application.ProviderDispatchIdentity
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		source, err := s.lockOriginalDelivery(tx, d)
		i = source.ProviderDispatchIdentity
		return err
	})
	return i, err
}
