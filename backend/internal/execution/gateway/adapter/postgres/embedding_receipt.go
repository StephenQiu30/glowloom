package postgres

import (
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// ReadSettledEmbeddingVector reads a fully settled, exact project purchase. It
// neither admits a request nor returns route credentials.
func ReadSettledEmbeddingVector(tx *gorm.DB, actor, scope, project, budget, release uuid.UUID, key string) ([]float32, error) {
	var row struct{ Receipt []byte }
	result := tx.Raw(`SELECT a.receipt FROM ai.request r
	  JOIN ai.hold h ON h.request_id=r.id AND h.closed
	  JOIN LATERAL (SELECT receipt FROM ai.attempt WHERE request_id=r.id AND receipt IS NOT NULL ORDER BY number DESC LIMIT 1) a ON true
	  WHERE r.scope_id=? AND r.idempotency_key=? AND r.actor_id=? AND r.project_id=? AND r.run_id=?
	    AND r.model_id=? AND r.state='settled' AND r.origin=?`,
		scope, key, actor, project, budget, release, domain.EmbeddingOrigin).Scan(&row)
	if result.Error != nil {
		return nil, result.Error
	}
	var receipt domain.Receipt
	if result.RowsAffected != 1 || json.Unmarshal(row.Receipt, &receipt) != nil {
		return nil, domain.ErrUnavailable
	}
	return domain.EmbeddingVector(receipt.Body)
}
