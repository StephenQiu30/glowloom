package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// ConfirmedGeneration pairs an approved proposal with its original Go receipt.
// Both are private. Only a verified output reference may leave the resolver.
type ConfirmedGeneration struct {
	RunID                   uuid.UUID
	Candidate, Confirmation []byte
}

// ReadConfirmedGenerations uses the current grant's run, never a client-provided
// session. A second match is enough to require an explicit user choice.
func ReadConfirmedGenerations(ctx context.Context, tx *gorm.DB, current uuid.UUID, source *uuid.UUID, eligible *gorm.DB) ([]ConfirmedGeneration, error) {
	var rows []ConfirmedGeneration
	q := tx.WithContext(ctx).
		Table("agent_business.run_authorization AS active").
		Select("previous.root_run_id AS run_id, p.body->'candidate' AS candidate, c.result AS confirmation").
		Joins("JOIN agent_business.run_authorization previous ON previous.session_id = active.session_id AND previous.scope = active.scope AND previous.created_at < active.created_at").
		Joins("JOIN agent_business.call_receipt c ON c.root_run_id = previous.root_run_id AND c.submission_id = previous.submission_id AND c.kind = 'tool' AND c.status = 'completed' AND c.name IN ('operation_confirm','operation_batch_confirm')").
		Joins("LEFT JOIN agent_business.proposal p ON p.proposal_id = previous.current_proposal_id AND p.root_run_id = previous.root_run_id AND EXISTS (SELECT 1 FROM agent_business.control_decision d WHERE d.root_run_id = p.root_run_id AND d.action = 'approve' AND d.body->>'proposal_id' = p.proposal_id::text AND d.body->>'candidate_hash' = p.candidate_hash)").
		Where("active.root_run_id = ?", current).
		Where("previous.root_run_id IN (?)", eligible)
	if source != nil {
		q = q.Where("previous.root_run_id = ?", *source)
	}
	err := q.Limit(2).Scan(&rows).Error
	return rows, err
}
