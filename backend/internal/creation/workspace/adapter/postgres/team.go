package postgres

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// TeamActorAccessFactory binds current identity checks to the team transaction.
type TeamActorAccessFactory func(*gorm.DB) application.TeamActorAccess

// TeamStore persists team governance using the existing database connection.
type TeamStore struct {
	db      *gorm.DB
	actors  TeamActorAccessFactory
	avatars TeamAvatarAccessFactory
	credits func(*gorm.DB) application.TeamCreditBook
}

// NewTeamStore injects identity authorization without opening another environment.
func NewTeamStore(db *gorm.DB, actors TeamActorAccessFactory) *TeamStore {
	return &TeamStore{db: db, actors: actors}
}

type teamTx struct {
	db              *gorm.DB
	actor           identity.Principal
	creationEnabled bool
	actors          application.TeamActorAccess
	clock           func() time.Time
	avatars         application.TeamAvatarAccess
	credits         application.TeamCreditBook
}

// WithCredits binds the active AI ledger to the team's authorization transaction.
func (s *TeamStore) WithCredits(factory func(*gorm.DB) application.TeamCreditBook) *TeamStore {
	s.credits = factory
	return s
}

func (t *teamTx) Credits() application.TeamCreditBook { return t.credits }

// TeamTransaction holds the shared governance lock before identity and team locks.
func (s *TeamStore) TeamTransaction(ctx context.Context, actor identity.Principal, clock func() time.Time, run func(application.TeamTx) error) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var settings struct{ TeamCreationEnabled bool }
		r := tx.Table("identity.platform_settings").
			Select("team_creation_enabled").
			Where("singleton").
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&settings)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return application.ErrTeamCreationClosed
		}
		if s.actors == nil {
			return application.ErrTeamForbidden
		}
		if err := s.actors(tx).CheckSession(ctx, actor, clock); err != nil {
			return err
		}
		if err := advisoryLockExtended(tx, "creation.team_management"); err != nil {
			return err
		}
		var avatars application.TeamAvatarAccess
		if s.avatars != nil {
			avatars = s.avatars(tx)
		}
		var credits application.TeamCreditBook
		if s.credits != nil {
			credits = s.credits(tx)
		}
		return run(&teamTx{credits: credits, avatars: avatars, db: tx, actor: actor, creationEnabled: settings.TeamCreationEnabled, actors: s.actors(tx), clock: clock})
	})
}

func (t *teamTx) RequireRecentAuthentication() error {
	return t.actors.CheckRecentSession(t.db.Statement.Context, t.actor, t.clock)
}
func (t *teamTx) Spaces() ([]application.Space, error) {
	personal := []application.Space{}
	if err := t.db.Table("workspace.creation_scope s").
		Select("s.id, s.kind, NULL::uuid AS team_id, '个人空间' AS name, 'owner' AS role, true AS writable, '' AS read_only_reason, u.avatar_asset_id AS avatar_id").
		Joins(`JOIN identity."user" u ON u.id = s.owner_user_id`).
		Where("s.kind = ? AND s.owner_user_id = ?", "personal", t.actor.ID).
		Order("s.id").
		Scan(&personal).Error; err != nil {
		return nil, err
	}
	teams := []application.Space{}
	if err := t.db.Table("workspace.creation_scope s").
		Select(`s.id, s.kind, t.id AS team_id, t.name, m.role,
			(t.status = 'active' AND NOT t.governance_blocked AND m.role <> 'viewer') AS writable,
			CASE WHEN t.governance_blocked THEN 'governance_blocked' WHEN t.status = 'archived' THEN 'archived' WHEN m.role = 'viewer' THEN 'viewer' ELSE '' END AS read_only_reason,
			t.avatar_asset_id AS avatar_id`).
		Joins("JOIN workspace.team t ON t.id = s.team_id").
		Joins("JOIN workspace.team_member m ON m.team_id = t.id").
		Where("s.kind = ? AND m.user_id = ? AND m.status = ? AND t.status IN ?",
			"team", t.actor.ID, "active", []string{"active", "archived"}).
		Order("s.id").
		Scan(&teams).Error; err != nil {
		return nil, err
	}
	return append(personal, teams...), nil
}
func (t *teamTx) CreationEnabled() bool { return t.creationEnabled }
func (t *teamTx) CreationCounts() (created, joined int64, err error) {
	err = t.db.Table("workspace.team").
		Where("created_by = ?", t.actor.ID).
		Where("(status = ? OR (status = ? AND resume_status = ?))", "active", "suspended", "active").
		Count(&created).Error
	if err != nil {
		return
	}
	err = t.db.Table("workspace.team_member").
		Where("user_id = ?", t.actor.ID).
		Where("status IN ?", []string{"active", "suspended"}).
		Count(&joined).Error
	return
}
func (t *teamTx) CreationReceipt(key uuid.UUID, hash string) (application.Team, bool, error) {
	var row struct {
		RequestHash  string
		ResponseBody platformdb.JSONB
	}
	r := t.db.Table("infra.idempotency_record").
		Select("request_hash, response_body").
		Where("actor_id = ? AND idem_key = ? AND NOT is_delete", t.actor.ID, "team.create:"+key.String()).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&row)
	if r.Error != nil {
		return application.Team{}, false, r.Error
	}
	if r.RowsAffected == 0 {
		return application.Team{}, false, nil
	}
	if row.RequestHash != hash {
		return application.Team{}, false, workspacesource.ErrIdempotencyConflict
	}
	var team application.Team
	if err := json.Unmarshal(row.ResponseBody, &team); err != nil {
		return team, false, err
	}
	return team, true, nil
}
func (t *teamTx) SaveCreationReceipt(key uuid.UUID, hash string, team application.Team, now time.Time) error {
	body, err := json.Marshal(team)
	if err != nil {
		return err
	}
	return t.db.Create(&idempotencyRecord{
		ID:           uuid.New(),
		ActorID:      t.actor.ID,
		IdemKey:      "team.create:" + key.String(),
		RequestHash:  hash,
		StatusCode:   201,
		ResponseBody: platformdb.JSONB(body),
		ExpiresAt:    now.Add(24 * time.Hour),
		CreateTime:   now,
		UpdateTime:   now,
	}).Error
}
func (t *teamTx) InsertTeam(name string, avatar *uuid.UUID, now time.Time) (application.Team, error) {
	team := application.Team{AvatarID: avatar, ID: uuid.New(), ScopeID: uuid.New(), PhysicalScopeID: uuid.New(), Name: name, Status: "active", ActorRole: application.TeamOwner, Revision: 1, MemberRevision: 1, MemberCount: 1, InvitationEnabled: true, CreatedAt: now}
	if err := t.db.Create(&organizationRecord{
		ID:         team.PhysicalScopeID,
		Name:       name,
		CreateTime: now,
		UpdateTime: now,
	}).Error; err != nil {
		return team, err
	}
	if err := t.db.Create(&teamRecord{
		ID:            team.ID,
		Name:          name,
		CreatedBy:     t.actor.ID,
		CreateTime:    now,
		UpdateTime:    now,
		AvatarAssetID: avatar,
	}).Error; err != nil {
		return team, err
	}
	if err := t.db.Select("team_id", "user_id", "role", "status", "joined_at", "source", "create_time", "update_time").
		Create(&teamMemberRecord{
			TeamID:     team.ID,
			UserID:     t.actor.ID,
			Role:       "team_owner",
			Status:     "active",
			JoinedAt:   now,
			Source:     "created",
			CreateTime: now,
			UpdateTime: now,
		}).Error; err != nil {
		return team, err
	}
	if err := t.db.Create(&creationScopeRecord{
		ID:              team.ScopeID,
		Kind:            "team",
		TeamID:          team.ID,
		PhysicalScopeID: team.PhysicalScopeID,
	}).Error; err != nil {
		return team, err
	}
	return team, nil
}
func (t *teamTx) LoadTeam(id uuid.UUID) (application.Team, error) {
	var team application.Team
	r := t.db.Table("workspace.team t").
		Select("t.id, t.avatar_asset_id AS avatar_id, t.name, t.status, t.revision, t.governance_blocked, t.invitation_enabled, t.create_time AS created_at, s.id AS scope_id, s.physical_scope_id, m.role AS actor_role, m.revision AS member_revision").
		Joins("JOIN workspace.creation_scope s ON s.team_id = t.id AND s.kind = ?", "team").
		Joins("JOIN workspace.team_member m ON m.team_id = t.id").
		Where("t.id = ? AND m.user_id = ? AND m.status = ? AND t.status IN ?",
			id, t.actor.ID, "active", []string{"active", "archived"}).
		Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "t, m", Raw: true}}).
		Scan(&team)
	if r.Error != nil {
		return team, r.Error
	}
	if r.RowsAffected != 1 {
		return team, workspacesource.ErrScopeNotFound
	}
	err := t.db.Table("workspace.team_member m").
		Joins(`JOIN identity."user" u ON u.id = m.user_id`).
		Where("m.team_id = ? AND m.status = ? AND u.status = ?", id, "active", "active").
		Where("NOT u.is_delete AND u.email_verified_at IS NOT NULL").
		Count(&team.MemberCount).Error
	return team, err
}
func (t *teamTx) SaveTeam(team application.Team, revision int64, now time.Time) error {
	r := t.db.Table("workspace.team").
		Where("id = ? AND revision = ?", team.ID, revision).
		Updates(map[string]any{
			"name":               team.Name,
			"avatar_asset_id":    team.AvatarID,
			"status":             team.Status,
			"invitation_enabled": team.InvitationEnabled,
			"revision":           team.Revision,
			"auth_epoch":         gorm.Expr("auth_epoch + 1"),
			"update_time":        now,
		})
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return application.ErrTeamRevisionConflict
	}
	return nil
}
func (t *teamTx) Members(id uuid.UUID, admin bool) ([]application.TeamMember, error) {
	members := []application.TeamMember{}
	projection := `m.user_id, u.display_name, u.avatar_asset_id AS avatar_id, m.role, m.joined_at`
	query := t.db.Table("workspace.team_member m").
		Joins(`JOIN identity."user" u ON u.id = m.user_id`).
		Where("m.team_id = ?", id)
	if admin {
		projection += `, u.email_key AS email, m.status, m.source, m.revision`
		query = query.Where("m.status IN ?", []string{"active", "suspended"})
	} else {
		query = query.Where("m.status = ? AND u.status = ?", "active", "active").
			Where("NOT u.is_delete AND u.email_verified_at IS NOT NULL")
	}
	err := query.Select(projection).Order("m.joined_at, m.user_id").Limit(100).Find(&members).Error
	return members, err
}
func (t *teamTx) Member(team, user uuid.UUID) (application.TeamMemberState, error) {
	var member application.TeamMemberState
	r := t.db.Table("workspace.team_member m").
		Select("m.user_id, m.role, m.status, m.revision, (u.status = 'active' AND NOT u.is_delete AND u.email_verified_at IS NOT NULL) AS account_available").
		Joins(`JOIN identity."user" u ON u.id = m.user_id`).
		Where("m.team_id = ? AND m.user_id = ?", team, user).
		Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "m"}}).
		Scan(&member)
	if r.Error != nil {
		return member, r.Error
	}
	if r.RowsAffected != 1 {
		return member, workspacesource.ErrScopeNotFound
	}
	return member, nil
}
func (t *teamTx) AvailableAdmins(team uuid.UUID) (int64, error) {
	var count int64
	err := t.db.Table("workspace.team_member m").
		Joins(`JOIN identity."user" u ON u.id = m.user_id`).
		Where("m.team_id = ? AND m.role IN ?", team, []string{application.TeamOwner, application.TeamAdmin}).
		Where("m.status = ? AND u.status = ?", "active", "active").
		Where("NOT u.is_delete AND u.email_verified_at IS NOT NULL").
		Count(&count).Error
	return count, err
}
func (t *teamTx) SaveMember(team uuid.UUID, member application.TeamMemberState, revision int64, now time.Time) error {
	r := t.db.Table("workspace.team_member").
		Where("team_id = ? AND user_id = ? AND revision = ?", team, member.UserID, revision).
		Updates(map[string]any{
			"status":      member.Status,
			"role":        member.Role,
			"revision":    member.Revision,
			"auth_epoch":  gorm.Expr("auth_epoch + 1"),
			"update_time": now,
		})
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return application.ErrTeamRevisionConflict
	}
	return t.db.Table("workspace.team").
		Where("id = ?", team).
		Updates(map[string]any{
			"auth_epoch":  gorm.Expr("auth_epoch + 1"),
			"revision":    gorm.Expr("revision + 1"),
			"update_time": now,
		}).Error
}
func (t *teamTx) AppendTeamEvent(team uuid.UUID, target *uuid.UUID, action, reason string, now time.Time, diffs ...map[string]string) error {
	if err := insertTeamEvent(t.db, t.actor.ID, team, target, action, reason, now, diffs...); err != nil {
		return err
	}
	var members []uuid.UUID
	if err := t.db.Table("workspace.team_member").
		Where("team_id = ?", team).
		Where("status IN ?", []string{"active", "suspended"}).
		Pluck("user_id", &members).Error; err != nil {
		return err
	}
	ids := append([]uuid.UUID{t.actor.ID}, members...)
	if target != nil {
		ids = append(ids, *target)
	}
	return t.actors.NotifyTeamAccounts(t.db.Statement.Context, ids, now)
}

func insertTeamEvent(db *gorm.DB, actor, team uuid.UUID, target *uuid.UUID, action, reason string, now time.Time, diffs ...map[string]string) error {
	diff := platformdb.JSONB("{}")
	if len(diffs) > 0 {
		encoded, err := json.Marshal(diffs[0])
		if err != nil {
			return err
		}
		diff = platformdb.JSONB(encoded)
	}
	return db.Create(&securityEventRecord{
		ID:           uuid.New(),
		ActorID:      actor,
		TargetUserID: target,
		TeamID:       team,
		ScopeKind:    "team",
		Action:       action,
		Result:       "success",
		Reason:       reason,
		CreatedAt:    now,
		SafeDiff:     diff,
	}).Error
}

func (t *teamTx) CanArchive(id uuid.UUID) error {
	var opsCount int64
	if err := t.db.Table("operation.operation o").
		Joins("JOIN workspace.project p ON p.id = o.project_id").
		Joins("JOIN workspace.creation_scope s ON s.physical_scope_id = p.org_id").
		Where("s.team_id = ? AND NOT o.is_delete AND o.status IN ?", id,
			[]string{"confirmed", "submitting", "submitted", "succeeded", "ingesting", "unknown", "reconciling", "manual", "cancelling"}).
		Limit(1).Count(&opsCount).Error; err != nil {
		return err
	}
	if opsCount > 0 {
		return application.ErrTeamStateConflict
	}
	var proposalCount int64
	if err := t.db.Table("identity.authority_proposal").
		Where("team_id = ? AND status = ? AND expires_at > ?", id, "pending", t.clock().UTC()).
		Limit(1).Count(&proposalCount).Error; err != nil {
		return err
	}
	if proposalCount > 0 {
		return application.ErrTeamStateConflict
	}
	return nil
}

func (t *teamTx) CanRestore(id uuid.UUID) error {
	creatorSub := t.db.Table("workspace.team").Select("created_by").Where("id = ?", id)
	var n int64
	if err := t.db.Table("workspace.team t").
		Where("t.created_by = (?)", creatorSub).
		Where("(t.status = ? OR (t.status = ? AND t.resume_status = ?))", "active", "suspended", "active").
		Count(&n).Error; err != nil {
		return err
	}
	if n >= 5 {
		return application.ErrTeamCapacity
	}
	return nil
}

func (t *teamTx) RevokePendingInvitations(team uuid.UUID, now time.Time) error {
	return t.actors.RevokePendingTeamInvitations(t.db.Statement.Context, team, now)
}
