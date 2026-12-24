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

// TeamGovernanceFactory binds workspace mutations to the current identity transaction.
type TeamGovernanceFactory func(*gorm.DB) application.TeamGovernance

// GovernanceStore shares the platform singleton lock with team changes and deletion.
type GovernanceStore struct {
	db               *gorm.DB
	teams            TeamGovernanceFactory
	canvasInvitation func(*gorm.DB) application.CanvasInvitationAccess
	source           bool
}

// NewGovernanceStore injects the existing database and transaction-bound workspace gateway.
func NewGovernanceStore(db *gorm.DB, teams TeamGovernanceFactory) *GovernanceStore {
	return &GovernanceStore{db: db, teams: teams}
}

// WithCanvasInvitationAccess supplies an authorization reader bound to the same transaction.
func (s *GovernanceStore) WithCanvasInvitationAccess(factory func(*gorm.DB) application.CanvasInvitationAccess) *GovernanceStore {
	s.canvasInvitation = factory
	return s
}

// NewSourceGovernanceStore enables restricted Identity-only source decisions.
func NewSourceGovernanceStore(db *gorm.DB) *GovernanceStore {
	return &GovernanceStore{db: db, source: true}
}

type governanceTx struct {
	canvasInvitation application.CanvasInvitationAccess
	*authTx
	actor     domain.User
	principal application.Principal
	settings  application.PlatformSettings
	teams     application.TeamGovernance
	source    bool
}

// GovernanceTransaction holds the shared settings lock before checking current session and authority.
func (s *GovernanceStore) GovernanceTransaction(ctx context.Context, actor application.Principal, recent bool, clock func() time.Time, run func(application.GovernanceTx) error) error {
	runTx := func(tx *gorm.DB) error {
		var settings application.PlatformSettings
		r := tx.Table("identity.platform_settings").
			Select("registration_enabled, team_creation_enabled, revision").
			Where("singleton = ?", true).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&settings)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return application.ErrForbidden
		}
		user, err := lockSelfActor(tx, actor, clock)
		if err != nil {
			return err
		}
		if recent {
			if err := NewStore(tx).CheckRecentSession(ctx, actor, clock); err != nil {
				return err
			}
		}
		g := &governanceTx{authTx: &authTx{db: tx, invitationTeams: s.teams}, actor: user, principal: actor, settings: settings, source: s.source}
		if s.teams != nil {
			g.teams = s.teams(tx)
		}
		if s.canvasInvitation != nil {
			g.canvasInvitation = s.canvasInvitation(tx)
		}
		return run(g)
	}
	return s.db.WithContext(ctx).Transaction(runTx)
}

// Actor defines the explicit governance contract.
func (t *governanceTx) Actor() domain.User { return t.actor }

// RequirePlatform defines the explicit governance contract.
func (t *governanceTx) RequirePlatform() error {
	if t.actor.PlatformRole != "platform_admin" || t.actor.PlatformEpoch != t.principal.PlatformEpoch {
		return application.ErrForbidden
	}
	return nil
}

// User defines the explicit governance contract.
func (t *governanceTx) User(id uuid.UUID) (domain.User, error) { return t.AccountByID(id) }

// TeamGovernance defines the explicit governance contract.
func (t *governanceTx) TeamGovernance() application.TeamGovernance { return t.teams }

// AvailablePlatformAdmins defines the explicit governance contract.
func (t *governanceTx) AvailablePlatformAdmins() (int64, error) {
	var n int64
	q := t.db.Table(`identity."user" AS u`).
		Where("platform_role = ? AND status = ? AND email_verified_at IS NOT NULL AND NOT is_delete", "platform_admin", "active")
	if t.source {
		q = q.Where("NOT EXISTS (SELECT 1 FROM identity.account_qualification_change q WHERE q.target_id = u.id AND q.outcome = 'pending' AND q.action IN ('disable','delete','revoke_admin'))")
	}
	err := q.Count(&n).Error
	return n, err
}

// ChangeUser defines the explicit governance contract.
func (t *governanceTx) ChangeUser(u domain.User, c application.UserGovernanceChange, now time.Time) error {
	if c.Action == "delete" {
		deletion := &accountDeletionTx{emailAuthTx: &emailAuthTx{authTx: t.authTx}, user: u}
		if t.source {
			if err := deletion.softDeleteIdentity(now); err != nil {
				return err
			}
			return deletion.cancelOwnedGovernance(now)
		}
		impact, err := deletion.Impact()
		if err != nil {
			return err
		}
		if len(impact.BlockingDuties) > 0 {
			return application.ErrDeletionDuties
		}
		return deletion.softDelete(now)
	}
	values := map[string]any{"revision": gorm.Expr("revision+1"), "update_time": now}
	revoke := false
	switch c.Action {
	case "disable":
		values["status"] = "disabled"
		values["session_epoch"] = gorm.Expr("session_epoch+1")
		values["platform_epoch"] = gorm.Expr("platform_epoch+1")
		revoke = true
	case "enable":
		values["status"] = "active"
	case "unlock":
		values["failed_login_count"] = 0
		values["locked_until"] = nil
	case "revoke_sessions":
		values["session_epoch"] = gorm.Expr("session_epoch+1")
		revoke = true
	case "revoke_admin":
		values["platform_role"] = "creator"
		values["platform_epoch"] = gorm.Expr("platform_epoch+1")
	case "grant_admin":
		values["platform_role"] = "platform_admin"
		values["platform_epoch"] = gorm.Expr("platform_epoch+1")
	case "profile_reset":
		if c.ResetName {
			values["display_name"] = "创作者"
		}
		if c.ResetAvatar {
			values["avatar_asset_id"] = nil
		}
	default:
		return application.ErrInvalidGovernance
	}
	result := t.db.Table(`identity."user"`).Where("id=? AND revision=? AND NOT is_delete", u.ID, u.Revision).Updates(values)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return domain.ErrRevisionConflict
	}
	if c.Action == "unlock" {
		if err := t.db.Table("identity.login_guard").
			Where("login_key = ?", c.LoginGuardKey).
			Updates(map[string]any{
				"failure_times": gorm.Expr("'{}'"),
				"locked_until":  nil,
			}).Error; err != nil {
			return err
		}
	}
	if revoke {
		if err := t.RevokeAccountSessions(u.ID, now); err != nil {
			return err
		}
		if err := t.db.Table("identity.auth_challenge").
			Where("user_id = ? AND revoked_at IS NULL AND consumed_at IS NULL", u.ID).
			Update("revoked_at", now).Error; err != nil {
			return err
		}
	}
	return nil
}

// Settings reads current platform policy under current platform authorization.
func (t *governanceTx) Settings() application.PlatformSettings { return t.settings }

// SaveSettings defines the explicit governance contract.
func (t *governanceTx) SaveSettings(s application.PlatformSettings, actor uuid.UUID, now time.Time) error {
	r := t.db.Table("identity.platform_settings").
		Where("singleton = ? AND revision = ?", true, s.Revision-1).
		Updates(map[string]any{
			"registration_enabled":  s.RegistrationEnabled,
			"team_creation_enabled": s.TeamCreationEnabled,
			"revision":              s.Revision,
			"updated_by":            actor,
			"update_time":           now,
		})
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrRevisionConflict
	}
	return nil
}

// InsertProposal defines the explicit governance contract.
func (t *governanceTx) InsertProposal(p application.AuthorityProposal) error {
	if err := t.db.Table("identity.authority_proposal").
		Where("status = ? AND expires_at <= ?", "pending", p.CreatedAt).
		Updates(map[string]any{
			"status":     "expired",
			"revision":   gorm.Expr("revision + 1"),
			"updated_at": p.CreatedAt,
		}).Error; err != nil {
		return err
	}
	var pendingCount int64
	q := t.db.Table("identity.authority_proposal").Where("status = ?", "pending")
	if p.Kind == "platform_grant" {
		q = q.Where("kind = ? AND target_user_id = ?", "platform_grant", p.TargetUserID)
	} else {
		q = q.Where("team_id = ?", p.TeamID)
	}
	if err := q.Limit(1).Count(&pendingCount).Error; err != nil {
		return err
	}
	if pendingCount > 0 {
		return application.ErrGovernanceConflict
	}
	return t.db.Create(&authorityProposalRecord{
		ID:                      p.ID,
		Kind:                    p.Kind,
		TeamID:                  p.TeamID,
		SourceUserID:            p.SourceUserID,
		TargetUserID:            p.TargetUserID,
		Status:                  p.Status,
		ExpiresAt:               p.ExpiresAt,
		Reason:                  p.Reason,
		SourceAuthorityRevision: p.SourceAuthorityRevision,
		TargetRevision:          p.TargetRevision,
		TeamRevision:            p.TeamRevision,
		Revision:                p.Revision,
		CreatedAt:               p.CreatedAt,
		UpdatedAt:               p.CreatedAt,
		TargetEmailVersion:      p.TargetEmailVersion,
		TargetCredentialEpoch:   p.TargetCredentialEpoch,
	}).Error
}

// Proposal defines the explicit governance contract.
func (t *governanceTx) Proposal(id uuid.UUID) (application.AuthorityProposal, error) {
	var p application.AuthorityProposal
	r := t.db.Table("identity.authority_proposal").
		Where("id = ?", id).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&p)
	if r.Error != nil {
		return p, r.Error
	}
	if r.RowsAffected != 1 {
		return p, domain.ErrUserNotFound
	}
	return p, nil
}

// SaveProposal defines the explicit governance contract.
func (t *governanceTx) SaveProposal(p application.AuthorityProposal, now time.Time) error {
	r := t.db.Table("identity.authority_proposal").
		Where("id = ? AND revision = ? AND status = ?", p.ID, p.Revision-1, "pending").
		Updates(map[string]any{
			"status":     p.Status,
			"revision":   p.Revision,
			"updated_at": now,
		})
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrRevisionConflict
	}
	return nil
}

// AppendGovernanceEvent defines the explicit governance contract.
func (t *governanceTx) AppendGovernanceEvent(target, team *uuid.UUID, action, reason string, now time.Time) error {
	scope := "platform"
	if team != nil {
		scope = "team"
	}
	return t.db.Create(&securityEventRecord{
		ID:           uuid.New(),
		ActorID:      &t.actor.ID,
		TargetUserID: target,
		TeamID:       team,
		ScopeKind:    scope,
		Action:       action,
		Result:       "success",
		Reason:       reason,
		CreatedAt:    now,
	}).Error
}

func (t *governanceTx) ProposalReceipt(key uuid.UUID, hash string) (application.AuthorityProposal, bool, error) {
	var row struct {
		RequestHash  string
		ResponseBody platformdb.JSONB
	}
	r := t.db.Table("infra.idempotency_record").
		Select("request_hash, response_body").
		Where("actor_id = ? AND idem_key = ? AND NOT is_delete", t.actor.ID, "authority.propose:"+key.String()).
		Scan(&row)
	if r.Error != nil {
		return application.AuthorityProposal{}, false, r.Error
	}
	if r.RowsAffected == 0 {
		return application.AuthorityProposal{}, false, nil
	}
	if row.RequestHash != hash {
		return application.AuthorityProposal{}, false, application.ErrGovernanceConflict
	}
	var p application.AuthorityProposal
	if err := json.Unmarshal(row.ResponseBody, &p); err != nil {
		return p, false, err
	}
	return p, true, nil
}
func (t *governanceTx) SaveProposalReceipt(key uuid.UUID, hash string, p application.AuthorityProposal, now time.Time) error {
	body, err := json.Marshal(p)
	if err != nil {
		return err
	}
	return t.db.Create(&idempotencyRecord{
		ID:           uuid.New(),
		ActorID:      t.actor.ID,
		IdemKey:      "authority.propose:" + key.String(),
		RequestHash:  hash,
		StatusCode:   201,
		ResponseBody: platformdb.JSONB(body),
		ExpiresAt:    now.Add(24 * time.Hour),
		CreateTime:   now,
		UpdateTime:   now,
	}).Error
}

// CancelStaleHandovers retires proposals which can never pass the team
// revision check again. They must not block recovery until their old deadline.
func (t *governanceTx) CancelStaleHandovers(team application.FrozenTeam, now time.Time) error {
	var stale []struct {
		ID           uuid.UUID
		TargetUserID uuid.UUID
	}
	if err := t.db.Table("identity.authority_proposal").
		Select("id, target_user_id").
		Where("team_id = ? AND team_revision <> ? AND status = ? AND expires_at > ?", team.ID, team.Revision, "pending", now).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&stale).Error; err != nil {
		return err
	}
	if len(stale) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, len(stale))
	for i, s := range stale {
		ids[i] = s.ID
	}
	if err := t.db.Table("identity.authority_proposal").
		Where("id IN ?", ids).
		Updates(map[string]any{
			"status":     "cancelled",
			"revision":   gorm.Expr("revision + 1"),
			"updated_at": now,
		}).Error; err != nil {
		return err
	}
	for _, s := range stale {
		target := s.TargetUserID
		if err := t.AppendGovernanceEvent(&target, &team.ID, "authority.cancelled", "冻结团队的授权状态已变化，需重新复核", now); err != nil {
			return err
		}
	}
	return nil
}

// ActiveTeamRecipients is used only after locking all affected teams. A single
// account change sends at most one generic notice per verified recipient.
func (t *governanceTx) ActiveTeamRecipients(teams, exclude []uuid.UUID) ([]string, error) {
	var emails []string
	err := t.db.Table(`identity."user" AS u`).
		Joins("JOIN workspace.team_member m ON m.user_id = u.id").
		Distinct("u.email_key").
		Where("m.team_id IN ? AND m.status = ? AND u.status = ? AND NOT u.is_delete AND u.email_verified_at IS NOT NULL AND u.id NOT IN ?", teams, "active", "active", exclude).
		Scan(&emails).Error
	return emails, err
}
