package postgres

import (
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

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
	return g.db.Exec(`SELECT pg_advisory_xact_lock(hashtextextended('creation.team_management',0))`).Error
}

// AccountAccessChanged invalidates team access versions and freezes teams lacking an available owner.
func (g *TeamGovernance) AccountAccessChanged(user uuid.UUID, now time.Time) ([]identity.FrozenTeam, error) {
	if err := g.lockManagement(); err != nil {
		return nil, err
	}
	var frozen []identity.FrozenTeam
	err := g.db.Raw(`WITH affected AS MATERIALIZED (
		SELECT t.id, t.governance_blocked AS was_blocked FROM workspace.team t
		JOIN workspace.team_member m ON m.team_id=t.id
		WHERE m.user_id=? AND m.status<>'removed' FOR UPDATE OF t
	), changed AS (
		UPDATE workspace.team t SET governance_blocked=a.was_blocked OR NOT EXISTS(
			SELECT 1 FROM workspace.team_member m JOIN identity."user" u ON u.id=m.user_id
			WHERE m.team_id=t.id AND m.role='team_owner' AND m.status='active'
				AND u.status='active' AND NOT u.is_delete AND u.email_verified_at IS NOT NULL
		),auth_epoch=t.auth_epoch+1,revision=t.revision+1,update_time=?
		FROM affected a WHERE t.id=a.id
		RETURNING t.id,t.revision,t.governance_blocked,NOT a.was_blocked AS newly_blocked
	) SELECT id,revision,newly_blocked FROM changed WHERE governance_blocked`, user, now).Scan(&frozen).Error
	return frozen, err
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
	r := g.db.Raw(`SELECT status,governance_blocked,revision FROM workspace.team WHERE id=? FOR UPDATE`, team).Scan(&row)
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
	r = g.db.Raw(`SELECT role FROM workspace.team_member WHERE team_id=? AND user_id=? AND status='active' FOR UPDATE`, team, target).Scan(&role)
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
	r = g.db.Raw(`SELECT role,status,revision FROM workspace.team_member WHERE team_id=? AND user_id=? FOR UPDATE`, team, source).Scan(&member)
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
	var scope uuid.UUID
	if g.credits == nil {
		return scope, billing.MemberCredit{}, identity.ErrGovernanceConflict
	}
	if err := g.db.Raw("SELECT id FROM workspace.creation_scope WHERE kind='team' AND team_id=?", team).Row().Scan(&scope); err != nil {
		return scope, billing.MemberCredit{}, err
	}
	policy, err := g.credits.OwnerPolicy(scope, target)
	return scope, policy, err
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
	old := g.db.Exec(`UPDATE workspace.team_member SET role='member',auth_epoch=auth_epoch+1,revision=revision+1,update_time=?
        WHERE team_id=? AND role='team_owner' AND user_id<>?`, now, *p.TeamID, p.TargetUserID)
	if old.Error != nil {
		return old.Error
	}
	if !takeover && old.RowsAffected != 1 {
		return identity.ErrGovernanceConflict
	}
	next := g.db.Exec(`UPDATE workspace.team_member SET role='team_owner',auth_epoch=auth_epoch+1,revision=revision+1,update_time=?
        WHERE team_id=? AND user_id=? AND status='active'`, now, *p.TeamID, p.TargetUserID)
	if next.Error != nil {
		return next.Error
	}
	if next.RowsAffected != 1 {
		return identity.ErrGovernanceConflict
	}
	return g.db.Exec(`UPDATE workspace.team SET governance_blocked=false,revision=revision+1,auth_epoch=auth_epoch+1,update_time=? WHERE id=?`, now, *p.TeamID).Error
}

// CheckInvitation checks current invitation policy and returns any removed membership version.
func (g *TeamGovernance) CheckInvitation(team, actor uuid.UUID, email, role string) (*int64, error) {
	if err := g.lockManagement(); err != nil {
		return nil, err
	}
	if role != application.TeamMemberRole && role != application.TeamAdmin && role != application.TeamViewer {
		return nil, identity.ErrInvalidGovernance
	}
	var allowed bool
	if err := g.db.Raw(`SELECT EXISTS(SELECT 1 FROM workspace.team t JOIN workspace.team_member m ON m.team_id=t.id WHERE t.id=? AND t.status='active' AND NOT t.governance_blocked AND t.invitation_enabled AND m.user_id=? AND m.status='active' AND (m.role='team_owner' OR (m.role='team_admin' AND ? <> 'team_admin')))`, team, actor, role).Scan(&allowed).Error; err != nil {
		return nil, err
	}
	if !allowed {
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
	var available bool
	if err := g.db.Raw(`SELECT EXISTS(SELECT 1 FROM workspace.team WHERE id=? AND status='active' AND NOT governance_blocked AND invitation_enabled)`, team).Scan(&available).Error; err != nil {
		return nil, err
	}
	if !available {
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
	err := g.db.Raw(`SELECT name FROM workspace.team WHERE id=?`, team).Scan(&name).Error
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
	if err := g.db.Exec(`INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,joined_by,source) VALUES(?,?,?,'active',?,?,'invited') ON CONFLICT(team_id,user_id) DO UPDATE SET role=EXCLUDED.role,status='active',joined_at=EXCLUDED.joined_at,joined_by=EXCLUDED.joined_by,source='invited',auth_epoch=workspace.team_member.auth_epoch+1,revision=workspace.team_member.revision+1,update_time=?`, *i.TeamID, user, *i.TeamRole, now, i.InviterID, now).Error; err != nil {
		return err
	}
	return g.db.Exec(`UPDATE workspace.team SET revision=revision+1,auth_epoch=auth_epoch+1,update_time=? WHERE id=?`, now, *i.TeamID).Error
}

// AuthorizeInvitations checks management authority without requiring invitations to be enabled.
func (g *TeamGovernance) AuthorizeInvitations(team, actor uuid.UUID) error {
	if err := g.lockManagement(); err != nil {
		return err
	}
	var allowed bool
	if err := g.db.Raw(`SELECT EXISTS(SELECT 1 FROM workspace.team t JOIN workspace.team_member m ON m.team_id=t.id WHERE t.id=? AND t.status IN ('active','archived') AND m.user_id=? AND m.status='active' AND m.role IN ('team_owner','team_admin'))`, team, actor).Scan(&allowed).Error; err != nil {
		return err
	}
	if !allowed {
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
	err := g.db.Raw(`SELECT revision FROM workspace.team WHERE id=?`, team).Scan(&revision).Error
	return revision, err
}

// ActiveInvitationMember preserves roles if the recipient joined another way before accepting.
func (g *TeamGovernance) ActiveInvitationMember(team, user uuid.UUID) (bool, error) {
	if err := g.lockManagement(); err != nil {
		return false, err
	}
	var active bool
	err := g.db.Raw(`SELECT EXISTS(SELECT 1 FROM workspace.team_member WHERE team_id=? AND user_id=? AND status='active')`, team, user).Scan(&active).Error
	return active, err
}
