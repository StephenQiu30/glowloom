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
	err := tx.WithContext(ctx).Raw(`
		SELECT previous.root_run_id AS run_id, p.body->'candidate' AS candidate, c.result AS confirmation
		FROM agent_business.run_authorization active
		JOIN agent_business.run_authorization previous ON previous.session_id = active.session_id
			AND previous.scope = active.scope AND previous.created_at < active.created_at
		JOIN agent_business.call_receipt c ON c.root_run_id = previous.root_run_id
			AND c.submission_id = previous.submission_id AND c.kind = 'tool' AND c.status = 'completed'
			AND c.name IN ('operation_confirm','operation_batch_confirm')
		LEFT JOIN agent_business.proposal p ON p.proposal_id = previous.current_proposal_id
			AND p.root_run_id = previous.root_run_id AND EXISTS (
				SELECT 1 FROM agent_business.control_decision d WHERE d.root_run_id = p.root_run_id
				AND d.action='approve' AND d.body->>'proposal_id'=p.proposal_id::text
				AND d.body->>'candidate_hash'=p.candidate_hash
			)
		WHERE active.root_run_id = ? AND (?::uuid IS NULL OR previous.root_run_id = ?)
		AND previous.root_run_id IN (?)
		LIMIT 2`, current, source, source, eligible).Scan(&rows).Error
	return rows, err
}
