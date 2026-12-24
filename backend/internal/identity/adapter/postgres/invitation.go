package postgres

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func (t *governanceTx) Invitation(id uuid.UUID, hash []byte) (application.Invitation, error) {
	var i application.Invitation
	q := t.db.Table("identity.invitation")
	if id != uuid.Nil {
		q = q.Where("id=?", id)
	} else {
		q = q.Where("token_hash=?", hash)
	}
	r := q.Find(&i)
	if r.Error != nil {
		return i, r.Error
	}
	if r.RowsAffected != 1 {
		return i, application.ErrProofInvalid
	}
	return i, nil
}
func (t *governanceTx) InsertInvitation(i application.Invitation) error {
	if err := t.db.Table("identity.invitation").
		Where("status = ? AND expires_at <= ?", "pending", i.CreatedAt).
		Updates(map[string]any{
			"status":      "expired",
			"link_key_id": nil,
			"link_secret": nil,
			"revision":    gorm.Expr("revision + 1"),
			"updated_at":  i.CreatedAt,
		}).Error; err != nil {
		return err
	}
	var pending application.PendingTeamInvitationError
	row := t.db.Table("identity.invitation").
		Select("id, revision").
		Where("kind = ? AND team_id IS NOT DISTINCT FROM ?::uuid AND email_key = ? AND status = ?", i.Kind, i.TeamID, i.EmailKey, "pending").
		Scan(&pending)
	if row.Error != nil {
		return row.Error
	}
	if row.RowsAffected != 0 {
		if i.TeamID != nil {
			return &pending
		}
		return application.ErrGovernanceConflict
	}
	if i.TeamID != nil {
		var n int64
		if err := t.db.Table("identity.invitation").
			Where("team_id = ? AND status = ?", i.TeamID, "pending").
			Count(&n).Error; err != nil {
			return err
		}
		if n >= 100 {
			return application.ErrGovernanceConflict
		}
	}
	return t.db.Create(&invitationRecord{
		ID:                 i.ID,
		Kind:               i.Kind,
		TeamID:             i.TeamID,
		EmailKey:           i.EmailKey,
		TeamRole:           i.TeamRole,
		InviterID:          i.InviterID,
		Status:             i.Status,
		TokenHash:          i.TokenHash,
		ExpiresAt:          i.ExpiresAt,
		MembershipRevision: i.MembershipRevision,
		Revision:           i.Revision,
		CreatedAt:          i.CreatedAt,
		UpdatedAt:          i.CreatedAt,
		PlatformIssued:     i.PlatformIssued,
		CanvasID:           i.CanvasID,
		ProjectID:          i.ProjectID,
		ScopeID:            i.ScopeID,
		LinkKeyID:          nullableString(i.LinkKeyID),
		LinkSecret:         i.LinkSecret,
	}).Error
}
func (t *governanceTx) SaveInvitation(i application.Invitation, now time.Time) error {
	values := map[string]any{
		"status":           i.Status,
		"token_hash":       i.TokenHash,
		"expires_at":       i.ExpiresAt,
		"accepted_user_id": i.AcceptedUserID,
		"revision":         i.Revision,
		"updated_at":       now,
	}
	if i.Status != "pending" {
		values["link_key_id"] = nil
		values["link_secret"] = nil
	}
	r := t.db.Table("identity.invitation").
		Where("id = ? AND revision = ? AND status = ?", i.ID, i.Revision-1, "pending").
		Updates(values)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrRevisionConflict
	}
	return nil
}
func (t *governanceTx) InvitationReceipt(key uuid.UUID, hash string) (application.Invitation, bool, error) {
	var row struct {
		RequestHash  string
		ResponseBody platformdb.JSONB
	}
	r := t.db.Table("infra.idempotency_record").
		Select("request_hash, response_body").
		Where("actor_id = ? AND idem_key = ? AND NOT is_delete", t.actor.ID, "invitation.create:"+key.String()).
		Scan(&row)
	if r.Error != nil {
		return application.Invitation{}, false, r.Error
	}
	if r.RowsAffected == 0 {
		return application.Invitation{}, false, nil
	}
	if row.RequestHash != hash {
		return application.Invitation{}, false, application.ErrGovernanceConflict
	}
	var id uuid.UUID
	if err := json.Unmarshal(row.ResponseBody, &id); err != nil {
		return application.Invitation{}, false, err
	}
	i, err := t.Invitation(id, nil)
	return i, true, err
}
func (t *governanceTx) SaveInvitationReceipt(key uuid.UUID, hash string, i application.Invitation, now time.Time) error {
	body, err := json.Marshal(i.ID)
	if err != nil {
		return err
	}
	expires := now.Add(24 * time.Hour)
	if i.CanvasID != nil {
		expires = i.ExpiresAt
	}
	return t.db.Create(&idempotencyRecord{
		ID:           uuid.New(),
		ActorID:      t.actor.ID,
		IdemKey:      "invitation.create:" + key.String(),
		RequestHash:  hash,
		StatusCode:   201,
		ResponseBody: platformdb.JSONB(body),
		ExpiresAt:    expires,
		CreateTime:   now,
		UpdateTime:   now,
	}).Error
}
func (t *governanceTx) ReserveInvitationMail(email string, now time.Time) error {
	return t.reserveInvitationBudget("invitation/"+email, now, 5, 10, time.Minute)
}

// ReserveCanvasInvitation caps issuer and team bursts while allowing different recipients.
func (t *governanceTx) ReserveCanvasInvitation(email string, team uuid.UUID, now time.Time) error {
	if err := t.ReserveInvitationMail(email, now); err != nil {
		return err
	}
	if err := t.reserveInvitationBudget("canvas-invitation/issuer/"+t.actor.ID.String(), now, 30, 80, 0); err != nil {
		return err
	}
	return t.reserveInvitationBudget("canvas-invitation/team/"+team.String(), now, 60, 150, 0)
}

func (t *governanceTx) reserveInvitationBudget(key string, now time.Time, hour, day int, interval time.Duration) error {
	b, err := t.Budget(key)
	if err != nil {
		return err
	}
	b.Prune(now)
	if wait := b.RetryAfter(now, hour, day, interval); wait > 0 {
		return &application.RateLimit{RetryAfter: wait}
	}
	b.SentAt = append(b.SentAt, now)
	return t.SaveBudget(key, b)
}

// RevokePendingTeamInvitations invalidates proofs under the caller's shared governance lock.
// A pool connection is rejected: invitation and team policy changes must commit together.
func (s *Store) RevokePendingTeamInvitations(ctx context.Context, team uuid.UUID, now time.Time) error {
	if s == nil || s.db == nil || s.db.Statement == nil {
		return application.ErrGovernanceConflict
	}
	if _, ok := s.db.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return application.ErrGovernanceConflict
	}
	return s.db.WithContext(ctx).Table("identity.invitation").
		Where("team_id = ? AND kind = ? AND status = ?", team, "team", "pending").
		Updates(map[string]any{
			"status":      "revoked",
			"link_key_id": nil,
			"link_secret": nil,
			"revision":    gorm.Expr("revision + 1"),
			"updated_at":  now,
		}).Error
}

func (t *governanceTx) CanvasInvitationTarget(ctx context.Context, actor application.Principal, id uuid.UUID, authorize bool) (application.CanvasInvitationTarget, error) {
	if t.canvasInvitation == nil {
		return application.CanvasInvitationTarget{}, application.ErrGovernanceConflict
	}
	return t.canvasInvitation(ctx, actor, id, authorize)
}

// ExpireCanvasInvitationLinks removes recoverable proofs in bounded batches.
func (s *Store) ExpireCanvasInvitationLinks(ctx context.Context, now time.Time, limit int) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var ids []uuid.UUID
		if err := tx.Table("identity.invitation").
			Select("id").
			Where("status = ? AND link_secret IS NOT NULL AND expires_at <= ?", "pending", now).
			Order("expires_at, id").
			Limit(limit).
			Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Scan(&ids).Error; err != nil {
			return err
		}
		if len(ids) == 0 {
			return nil
		}
		return tx.Table("identity.invitation").
			Where("id IN ?", ids).
			Updates(map[string]any{
				"status":      "expired",
				"link_key_id": nil,
				"link_secret": nil,
				"revision":    gorm.Expr("revision + 1"),
				"updated_at":  now,
			}).Error
	})
}
