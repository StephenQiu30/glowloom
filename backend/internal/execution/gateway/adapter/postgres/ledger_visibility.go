package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// CanReadLedger checks personal ownership or current team administration after caller authorization.
// The caller retains Identity and Creation authority locks in this same transaction.
func CanReadLedger(tx *gorm.DB, scope, actor uuid.UUID) (bool, error) {
	teamAdmin := tx.Table("workspace.team_member AS m").
		Select("1").
		Joins("JOIN workspace.team t ON t.id = m.team_id").
		Where("m.team_id = s.team_id AND m.user_id = ? AND m.role IN ? AND m.status = ?",
			actor, []string{"team_owner", "team_admin"}, "active").
		Where("t.status IN ? AND NOT t.governance_blocked", []string{"active", "archived"})
	var count int64
	err := tx.Table("workspace.creation_scope AS s").
		Where("s.id = ?", scope).
		Where("(s.kind = ? AND s.owner_user_id = ?) OR (s.kind = ? AND EXISTS (?))",
			"personal", actor, "team", teamAdmin).
		Limit(1).
		Count(&count).Error
	return count > 0, err
}
