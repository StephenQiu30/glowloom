package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// RequestLogRow is an explicit allowlist. Never expose raw contracts or receipts.
type RequestLogRow struct {
	ID        uuid.UUID `json:"id" binding:"required"`
	Model     string    `json:"model" binding:"required"`
	State     string    `json:"state" binding:"required"`
	Origin    string    `json:"origin" binding:"required"`
	CreatedAt time.Time `json:"created_at" binding:"required"`
	Attempts  int       `json:"attempts" binding:"required"`
	Suppliers string    `json:"suppliers" binding:"required"`
	Charged   *int64    `json:"charged,omitempty"`
}

// RequestLog returns the latest requests or a single matching request for platform administrators.
func (s *Store) RequestLog(ctx context.Context, id uuid.UUID) ([]RequestLogRow, error) {
	rows := []RequestLogRow{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		selectRows := tx.Table("ai.request").Select("id,contract->>'name' AS model,state,origin,created_at").Order("created_at DESC,id DESC").Limit(100)
		if id != uuid.Nil {
			selectRows = selectRows.Where("id=?", id)
		}
		return tx.Table("(?) AS r", selectRows).
			Select(`r.*,
				(SELECT count(*) FROM ai.attempt a WHERE a.request_id=r.id) AS attempts,
				COALESCE((SELECT string_agg(COALESCE(ch.name,s.name,left(a.route_id::text,8)),' → ' ORDER BY a.number)
					FROM ai.attempt a LEFT JOIN ai.credential c ON c.id=a.legacy_credential_id
					LEFT JOIN ai.model_release l ON l.id=a.release_id
					LEFT JOIN ai.route_verification v ON v.id=l.verification_id
					LEFT JOIN ai.channel ch ON ch.id=v.channel_id
					LEFT JOIN ai.supplier_account s ON s.id=c.supplier_id WHERE a.request_id=r.id),'') AS suppliers,
				(SELECT sum(m.spent_delta) FROM ai.money_event m WHERE m.request_id=r.id AND m.kind='settle') AS charged`).
			Order("r.created_at DESC, r.id DESC").
			Scan(&rows).Error
	})
	return rows, err
}
