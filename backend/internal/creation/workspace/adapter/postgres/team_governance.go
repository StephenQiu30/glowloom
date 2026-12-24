package postgres

import (
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"

	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
)

// OwnerCreditAccess is bound to the same transaction as the handover.
type OwnerCreditAccess interface {
	OwnerPolicy(scope, actor uuid.UUID) (billing.MemberCredit, error)
	Change(uuid.UUID, billing.CreditChange) (billing.MemberCredit, billing.MemberCredit, bool, error)
}

// TeamGovernance is a transaction-bound gateway used by identity governance.
// The caller must already hold the shared platform_settings governance lock.
type TeamGovernance struct {
	db      *gorm.DB
	credits OwnerCreditAccess
}

// NewTeamGovernance binds the workspace gateway to the caller existing transaction.
func NewTeamGovernance(tx *gorm.DB, credits OwnerCreditAccess) *TeamGovernance {
	return &TeamGovernance{db: tx, credits: credits}
}

func (g *TeamGovernance) lockManagement() error {
	return advisoryLockExtended(g.db, "creation.team_management")
}

// AccountAccessChanged invalidates team access versions and freezes teams lacking an available owner.
func (g *TeamGovernance) AccountAccessChanged(user uuid.UUID, now time.Time) ([]identity.FrozenTeam, error) {
	if err := g.lockManagement(); err != nil {
		return nil, err
	}
	var affected []struct {
		ID         uuid.UUID
		WasBlocked bool
	}
	if err := g.db.Table("workspace.team t").
		Select("t.id, t.governance_blocked AS was_blocked").
		Joins("JOIN workspace.team_member m ON m.team_id = t.id").
		Where("m.user_id = ? AND m.status <> ?", user, "removed").
		Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "t"}}).
		Scan(&affected).Error; err != nil {
		return nil, err
	}
	var frozen []identity.FrozenTeam
	for _, a := range affected {
		blocked := a.WasBlocked
		if !blocked {
			var ownerCount int64
			if err := g.db.Table("workspace.team_member m").
				Joins(`JOIN identity."user" u ON u.id = m.user_id`).
				Where("m.team_id = ? AND m.role = ? AND m.status = ? AND u.status = ? AND NOT u.is_delete AND u.email_verified_at IS NOT NULL",
					a.ID, "team_owner", "active", "active").
				Limit(1).Count(&ownerCount).Error; err != nil {
				return nil, err
			}
			blocked = ownerCount == 0
		}
		var updated struct {
			Revision int64
		}
		if err := g.db.Table("workspace.team").
			Model(&updated).
			Clauses(clause.Returning{Columns: []clause.Column{{Name: "revision"}}}).
			Where("id = ?", a.ID).
			Updates(map[string]any{
				"governance_blocked": blocked,
				"auth_epoch":         gorm.Expr("auth_epoch + 1"),
				"revision":           gorm.Expr("revision + 1"),
				"update_time":        now,
			}).Error; err != nil {
			return nil, err
		}
		if blocked {
			frozen = append(frozen, identity.FrozenTeam{
				ID:           a.ID,
				Revision:     updated.Revision,
				NewlyBlocked: !a.WasBlocked,
			})
		}
	}
	return frozen, nil
}

type lockedTransfer struct {
	sourceRevision, teamRevision int64
	reinstatement                bool
}

// PrepareTransfer checks current team and membership authority under the shared governance lock.
func (g *TeamGovernance) PrepareTransfer(team, source, target uuid.UUID, takeover bool, revision int64) (int64, int64, error) {
	state, err := g.lockTransfer(team, source, target, takeover, revision)
	return state.sourceRevision, state.teamRevision, err
}

func (g *TeamGovernance) lockTransfer(team, source, target uuid.UUID, takeover bool, revision int64) (lockedTransfer, error) {
	if err := g.lockManagement(); err != nil {
		return lockedTransfer{}, err
	}
	var row struct {
		Status            string
		GovernanceBlocked bool
		Revision          int64
	}
	r := g.db.Table("workspace.team").
		Select("status, governance_blocked, revision").
		Where("id = ?", team).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&row)
	if r.Error != nil {
		return lockedTransfer{}, r.Error
	}
	if r.RowsAffected != 1 {
		return lockedTransfer{}, workspacesource.ErrScopeNotFound
	}
	if row.Revision != revision {
		return lockedTransfer{}, domain.ErrRevisionConflict
	}
	// An archived team permits restoration, but no ordinary ownership
	// transfer. A frozen team can still need recovery before restoration.
	if row.Status != "active" && (!takeover || row.Status != "archived") {
		return lockedTransfer{}, application.ErrTeamStateConflict
	}
	if takeover != row.GovernanceBlocked || target == source {
		return lockedTransfer{}, application.ErrTeamStateConflict
	}
	var role string
	r = g.db.Table("workspace.team_member").
		Select("role").
		Where("team_id = ? AND user_id = ? AND status = ?", team, target, "active").
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&role)
	if r.Error != nil {
		return lockedTransfer{}, r.Error
	}
	if r.RowsAffected != 1 || (!takeover && role == application.TeamOwner) {
		return lockedTransfer{}, application.ErrTeamStateConflict
	}
	// Platform recovery can nominate a restricted member or the reinstated
	// incumbent. A pending proposal never changes anyone's credit policy.
	if takeover {
		return lockedTransfer{teamRevision: row.Revision, reinstatement: role == application.TeamOwner}, nil
	}
	var member struct {
		Role, Status string
		Revision     int64
	}
	r = g.db.Table("workspace.team_member").
		Select("role, status, revision").
		Where("team_id = ? AND user_id = ?", team, source).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&member)
	if r.Error != nil {
		return lockedTransfer{}, r.Error
	}
	if member.Role != application.TeamOwner || member.Status != "active" {
		return lockedTransfer{}, identity.ErrForbidden
	}
	_, policy, err := g.ownerPolicy(team, target)
	if err == nil && (policy.Ceiling != nil || policy.Paused) {
		err = identity.ErrOwnerCreditRestricted
	}
	return lockedTransfer{sourceRevision: member.Revision, teamRevision: row.Revision}, err
}

// Policy changes take the same team lock. Ordinary transfers check twice.
func (g *TeamGovernance) ownerPolicy(team, target uuid.UUID) (uuid.UUID, billing.MemberCredit, error) {
	var scope struct{ ID uuid.UUID }
	if g.credits == nil {
		return scope.ID, billing.MemberCredit{}, identity.ErrGovernanceConflict
	}
	if err := g.db.Table("workspace.creation_scope").Select("id").Where("kind = ? AND team_id = ?", "team", team).Take(&scope).Error; err != nil {
		return scope.ID, billing.MemberCredit{}, err
	}
	policy, err := g.credits.OwnerPolicy(scope.ID, target)
	return scope.ID, policy, err
}

// Only a confirmed platform takeover can clear restrictions. Reuse the
// immutable change history without moving funds or erasing prior usage.
func (g *TeamGovernance) releaseTakeoverCredit(p identity.AuthorityProposal, now time.Time) error {
	scope, before, err := g.ownerPolicy(*p.TeamID, p.TargetUserID)
	if err != nil || (before.Ceiling == nil && !before.Paused) {
		return err
	}
	after := before
	for _, action := range []string{"clear", "resume"} {
		if action == "clear" && after.Ceiling == nil || action == "resume" && !after.Paused {
			continue
		}
		var changed bool
		_, after, changed, err = g.credits.Change(scope, billing.CreditChange{
			CommandID: uuid.New(), OperatorID: p.SourceUserID, ActorID: p.TargetUserID,
			Revision: after.Revision, Action: action, Reason: p.Reason,
		})
		if err != nil {
			return err
		}
		if !changed {
			return identity.ErrGovernanceConflict
		}
	}
	diff := application.CreditPolicyDiff(before, after)
	diff["proposal_id"] = p.ID.String()
	return insertTeamEvent(g.db, p.SourceUserID, *p.TeamID, &p.TargetUserID,
		"member.credit_takeover", p.Reason, now, diff)
}

// AcceptTransfer atomically promotes the target and completes the recorded team handover.
func (g *TeamGovernance) AcceptTransfer(p identity.AuthorityProposal, now time.Time) error {
	if p.TeamID == nil || p.TeamRevision == nil {
		return identity.ErrGovernanceConflict
	}
	takeover := p.Kind == "platform_takeover"
	state, err := g.lockTransfer(*p.TeamID, p.SourceUserID, p.TargetUserID, takeover, *p.TeamRevision)
	if err != nil {
		return err
	}
	if !takeover && state.sourceRevision != p.SourceAuthorityRevision {
		return identity.ErrForbidden
	}
	// Reinstating the incumbent never authorizes a policy change.
	if takeover && !state.reinstatement {
		if err := g.releaseTakeoverCredit(p, now); err != nil {
			return err
		}
	}
	// The team lock and the surrounding governance transaction keep the handoff
	// atomic. Demote first so the unique owner index is never violated.
	old := g.db.Table("workspace.team_member").
		Where("team_id = ? AND role = ? AND user_id <> ?", *p.TeamID, "team_owner", p.TargetUserID).
		Updates(map[string]any{
			"role":        "member",
			"auth_epoch":  gorm.Expr("auth_epoch + 1"),
			"revision":    gorm.Expr("revision + 1"),
			"update_time": now,
		})
	if old.Error != nil {
		return old.Error
	}
	if !takeover && old.RowsAffected != 1 {
		return identity.ErrGovernanceConflict
	}
	next := g.db.Table("workspace.team_member").
		Where("team_id = ? AND user_id = ? AND status = ?", *p.TeamID, p.TargetUserID, "active").
		Updates(map[string]any{
			"role":        "team_owner",
			"auth_epoch":  gorm.Expr("auth_epoch + 1"),
			"revision":    gorm.Expr("revision + 1"),
			"update_time": now,
		})
	if next.Error != nil {
		return next.Error
	}
	if next.RowsAffected != 1 {
		return identity.ErrGovernanceConflict
	}
	return g.db.Table("workspace.team").
		Where("id = ?", *p.TeamID).
		Updates(map[string]any{
			"governance_blocked": false,
			"revision":           gorm.Expr("revision + 1"),
			"auth_epoch":         gorm.Expr("auth_epoch + 1"),
			"update_time":        now,
		}).Error
}

// CheckInvitation checks current invitation policy and returns any removed membership version.
func (g *TeamGovernance) CheckInvitation(team, actor uuid.UUID, email, role string) (*int64, error) {
	if err := g.lockManagement(); err != nil {
		return nil, err
	}
	if role != application.TeamMemberRole && role != application.TeamAdmin && role != application.TeamViewer {
		return nil, identity.ErrInvalidGovernance
	}
	var allowedCount int64
	if err := g.db.Table("workspace.team t").
		Joins("JOIN workspace.team_member m ON m.team_id = t.id").
		Where("t.id = ? AND t.status = ? AND NOT t.governance_blocked AND t.invitation_enabled", team, "active").
		Where("m.user_id = ? AND m.status = ? AND (m.role = ? OR (m.role = ? AND ? <> ?))",
			actor, "active", "team_owner", "team_admin", role, "team_admin").
		Limit(1).Count(&allowedCount).Error; err != nil {
		return nil, err
	}
	if allowedCount == 0 {
		return nil, identity.ErrForbidden
	}
	return g.checkInvitationTarget(team, email)
}

// CheckPlatformInvitation checks team policy and target membership without inventing membership for the platform actor.
func (g *TeamGovernance) CheckPlatformInvitation(team uuid.UUID, email, role string) (*int64, error) {
	if err := g.lockManagement(); err != nil {
		return nil, err
	}
	if role != application.TeamMemberRole && role != application.TeamViewer {
		return nil, identity.ErrInvalidGovernance
	}
	return g.checkInvitationTarget(team, email)
}

func (g *TeamGovernance) checkInvitationTarget(team uuid.UUID, email string) (*int64, error) {
	var availCount int64
	if err := g.db.Table("workspace.team").
		Where("id = ? AND status = ? AND NOT governance_blocked AND invitation_enabled", team, "active").
		Limit(1).Count(&availCount).Error; err != nil {
		return nil, err
	}
	if availCount == 0 {
		return nil, application.ErrTeamStateConflict
	}
	if email == "" {
		return nil, nil
	}
	var current struct {
		Status   string
		Revision int64
	}
	r := g.db.Table("workspace.team_member m").
		Select("m.status, m.revision").
		Joins(`JOIN identity."user" u ON u.id = m.user_id`).
		Where("m.team_id = ? AND u.email_key = ?", team, email).
		Find(&current)
	if r.Error != nil {
		return nil, r.Error
	}
	if r.RowsAffected == 0 {
		return nil, nil
	}
	if current.Status != "removed" {
		return nil, errors.Join(application.ErrTeamStateConflict, identity.ErrTeamInvitationAlreadyMember)
	}
	return &current.Revision, nil
}

// InvitationTeamName reads the current team name after recipient authorization.
func (g *TeamGovernance) InvitationTeamName(team uuid.UUID) (string, error) {
	var name string
	err := g.db.Table("workspace.team").Select("name").Where("id = ?", team).Scan(&name).Error
	return name, err
}

// AcceptInvitation joins only the verified addressed account after rechecking team authority.
func (g *TeamGovernance) AcceptInvitation(i identity.Invitation, user uuid.UUID, now time.Time) error {
	if err := g.lockManagement(); err != nil {
		return err
	}
	if i.TeamID == nil || i.TeamRole == nil {
		return identity.ErrGovernanceConflict
	}
	var revision *int64
	var err error
	if i.PlatformIssued {
		revision, err = g.CheckPlatformInvitation(*i.TeamID, i.EmailKey, *i.TeamRole)
	} else {
		revision, err = g.CheckInvitation(*i.TeamID, i.InviterID, i.EmailKey, *i.TeamRole)
	}
	if err != nil {
		return err
	}
	if (revision == nil) != (i.MembershipRevision == nil) || (revision != nil && *revision != *i.MembershipRevision) {
		return application.ErrTeamRevisionConflict
	}
	var seats, joined int64
	if err := g.db.Table("workspace.team_member").
		Where("team_id = ?", *i.TeamID).
		Where("status IN ?", []string{"active", "suspended"}).
		Count(&seats).Error; err != nil {
		return err
	}
	if err := g.db.Table("workspace.team_member").
		Where("user_id = ?", user).
		Where("status IN ?", []string{"active", "suspended"}).
		Count(&joined).Error; err != nil {
		return err
	}
	if seats >= 100 || joined >= 20 {
		if i.CanvasID != nil {
			return errors.Join(application.ErrTeamCapacity, identity.ErrCanvasInvitationTeamCapacity)
		}
		return application.ErrTeamCapacity
	}
	inviterID := i.InviterID
	if err := g.db.Select("team_id", "user_id", "role", "status", "joined_at", "joined_by", "source").
		Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "team_id"}, {Name: "user_id"}},
			DoUpdates: clause.Assignments(map[string]any{
				"role":        gorm.Expr("EXCLUDED.role"),
				"status":      "active",
				"joined_at":   gorm.Expr("EXCLUDED.joined_at"),
				"joined_by":   gorm.Expr("EXCLUDED.joined_by"),
				"source":      "invited",
				"auth_epoch":  gorm.Expr("workspace.team_member.auth_epoch + 1"),
				"revision":    gorm.Expr("workspace.team_member.revision + 1"),
				"update_time": now,
			}),
		}).Create(&teamMemberRecord{
		TeamID:   *i.TeamID,
		UserID:   user,
		Role:     *i.TeamRole,
		Status:   "active",
		JoinedAt: now,
		JoinedBy: &inviterID,
		Source:   "invited",
	}).Error; err != nil {
		return err
	}
	return g.db.Table("workspace.team").
		Where("id = ?", *i.TeamID).
		Updates(map[string]any{
			"revision":    gorm.Expr("revision + 1"),
			"auth_epoch":  gorm.Expr("auth_epoch + 1"),
			"update_time": now,
		}).Error
}

// AuthorizeInvitations checks management authority without requiring invitations to be enabled.
func (g *TeamGovernance) AuthorizeInvitations(team, actor uuid.UUID) error {
	if err := g.lockManagement(); err != nil {
		return err
	}
	var allowedCount int64
	if err := g.db.Table("workspace.team t").
		Joins("JOIN workspace.team_member m ON m.team_id = t.id").
		Where("t.id = ? AND t.status IN ? AND m.user_id = ? AND m.status = ? AND m.role IN ?",
			team, []string{"active", "archived"}, actor, "active", []string{"team_owner", "team_admin"}).
		Limit(1).Count(&allowedCount).Error; err != nil {
		return err
	}
	if allowedCount == 0 {
		return identity.ErrForbidden
	}
	return nil
}

// InvitationAuthority returns current team revision after membership authorization.
func (g *TeamGovernance) InvitationAuthority(team, actor uuid.UUID) (int64, error) {
	if err := g.AuthorizeInvitations(team, actor); err != nil {
		return 0, err
	}
	var revision int64
	err := g.db.Table("workspace.team").Select("revision").Where("id = ?", team).Scan(&revision).Error
	return revision, err
}

// ActiveInvitationMember preserves roles if the recipient joined another way before accepting.
func (g *TeamGovernance) ActiveInvitationMember(team, user uuid.UUID) (bool, error) {
	if err := g.lockManagement(); err != nil {
		return false, err
	}
	var count int64
	err := g.db.Table("workspace.team_member").
		Where("team_id = ? AND user_id = ? AND status = ?", team, user, "active").
		Limit(1).Count(&count).Error
	return count > 0, err
}
