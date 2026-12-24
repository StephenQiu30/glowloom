package postgres

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// revokeSessions locks every matching parent before its refresh records. Account
// and settings locks belong to the caller. The nested transaction also protects
// callers that catch an error without aborting their surrounding transaction.
func revokeSessions(db *gorm.DB, account uuid.UUID, only, except *uuid.UUID, now time.Time) error {
	return db.Transaction(func(tx *gorm.DB) error {
		q := tx.Table("identity.user_session").Select("id").Where("account_id = ?", account)
		if only != nil {
			q = q.Where("id = ?", *only)
		}
		if except != nil {
			q = q.Where("id <> ?", *except)
		}
		var sessions []struct{ ID uuid.UUID }
		if e := q.Order("id").Clauses(clause.Locking{Strength: "UPDATE"}).Find(&sessions).Error; e != nil {
			return e
		}
		for _, session := range sessions {
			id := session.ID
			if e := tx.Table("identity.user_session").
				Where("id = ? AND account_id = ?", id, account).
				Update("revoked_at", gorm.Expr("COALESCE(revoked_at, ?)", now)).Error; e != nil {
				return e
			}
		}
		for _, session := range sessions {
			id := session.ID
			if e := (&authTx{db: tx}).RevokeRefreshChain(id, now); e != nil {
				return e
			}
		}
		return nil
	})
}
