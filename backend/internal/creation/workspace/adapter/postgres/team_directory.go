package postgres

import (
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
)

func (t *teamTx) QueryMembers(id uuid.UUID, admin bool, f application.MemberFilter, position application.MemberPosition) ([]application.TeamMember, error) {
	members := []application.TeamMember{}
	projection := `m.user_id, u.display_name, u.avatar_asset_id AS avatar_id, m.role, m.joined_at`
	q := t.db.Table("workspace.team_member m").
		Joins(`JOIN identity."user" u ON u.id = m.user_id`).
		Where("m.team_id = ? AND m.joined_at <= ?", id, position.AsOf)
	if admin {
		projection += `, u.email_key AS email, m.status, m.source, m.revision, m.last_team_activity_at, (m.status = 'active' AND u.status = 'active' AND NOT u.is_delete AND u.email_verified_at IS NOT NULL) AS access_available`
	} else {
		q = q.Where("m.status = ? AND u.status = ? AND NOT u.is_delete AND u.email_verified_at IS NOT NULL", "active", "active")
	}
	if f.UserID != uuid.Nil {
		q = q.Where("m.user_id = ?", f.UserID)
	}
	if f.Role != "" {
		q = q.Where("m.role = ?", f.Role)
	}
	if f.Status != "" {
		q = q.Where("m.status = ?", f.Status)
	}
	if f.From != nil {
		q = q.Where("m.joined_at >= ?", *f.From)
	}
	if f.To != nil {
		q = q.Where("m.joined_at < ?", *f.To)
	}
	if f.Search != "" {
		if admin {
			q = q.Where("(strpos(lower(u.display_name), lower(?)) > 0 OR strpos(lower(u.email_key), lower(?)) > 0)", f.Search, f.Search)
		} else {
			q = q.Where("strpos(lower(u.display_name), lower(?)) > 0", f.Search)
		}
	}
	if position.UserID != uuid.Nil {
		q = q.Where("(m.joined_at, m.user_id) > (?, ?)", position.JoinedAt, position.UserID)
	}
	err := q.Select(projection).Order("m.joined_at, m.user_id").Limit(f.Limit + 1).Scan(&members).Error
	return members, err
}
