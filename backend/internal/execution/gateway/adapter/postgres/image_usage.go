package postgres

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// ImageUsageKind reads a delayed aggregator bill without submitting a generation.
const ImageUsageKind = "ai.image_usage"

// PendingImageUsage binds the billing lookup to the saved original attempt.
func (s *Store) PendingImageUsage(ctx context.Context, id uuid.UUID) (uuid.UUID, domain.Route, string, error) {
	var row struct {
		Attempt          uuid.UUID
		Route            platformdb.JSONB
		Ciphertext       []byte
		KeyID, Reference string
	}
	var route domain.Route
	q := s.db.WithContext(ctx).Table("ai.request AS r").
		Select("a.id AS attempt, a.contract AS route, k.key_id, k.ciphertext, a.receipt->>'upstream_id' AS reference").
		Joins("JOIN ai.attempt a ON a.request_id = r.id").
		Joins("JOIN ai.credential k ON k.id = a.credential_id").
		Where("r.id = ? AND r.state = ? AND a.state = ?", id, "unknown", "received").
		Where("r.contract->>'capability' = ? AND a.receipt->>'purchase_pending' = ?", "image.generate", "true").
		Where("NOT EXISTS(SELECT 1 FROM ai.reconciliation WHERE request_id = r.id)").
		Order("a.number DESC").
		Limit(1).
		Scan(&row)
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
