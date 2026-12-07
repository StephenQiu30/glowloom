package postgres

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// ImageUsageKind reads a delayed aggregator bill without submitting a generation.
const ImageUsageKind = "ai.image_usage"

// PendingImageUsage binds the billing lookup to the saved original attempt.
func (s *Store) PendingImageUsage(ctx context.Context, id uuid.UUID) (uuid.UUID, domain.Route, string, error) {
	var row struct {
		Attempt           uuid.UUID
		Route, Ciphertext []byte
		KeyID, Reference  string
	}
	var route domain.Route
	q := s.db.WithContext(ctx).Raw(`
SELECT a.id AS attempt, a.contract AS route, k.key_id, k.ciphertext, a.receipt->>'upstream_id' AS reference
FROM ai.request r JOIN ai.attempt a ON a.request_id=r.id
JOIN ai.credential k ON k.id=a.credential_id
WHERE r.id=? AND r.state='unknown' AND a.state='received'
  AND r.contract->>'capability'='image.generate' AND a.receipt->>'purchase_pending'='true'
  AND NOT EXISTS(SELECT 1 FROM ai.reconciliation WHERE request_id=r.id)
ORDER BY a.number DESC LIMIT 1`, id).Scan(&row)
	if q.Error != nil {
		return uuid.Nil, route, "", q.Error
	}
	if q.RowsAffected == 0 || row.Reference == "" {
		return uuid.Nil, route, "", nil
	}
	if err := json.Unmarshal(row.Route, &route); err != nil {
		return uuid.Nil, route, "", err
	}
	route.KeyID, route.Ciphertext = row.KeyID, row.Ciphertext
	return row.Attempt, route, row.Reference, nil
}
