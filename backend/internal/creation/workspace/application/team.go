package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

var (
	// ErrTeamCreationClosed reports the current platform team-creation policy.
	ErrTeamCreationClosed = errors.New("team creation is closed")
	// ErrTeamCapacity rejects exceeding the accepted initial capacity boundaries.
	ErrTeamCapacity = errors.New("team capacity exceeded")
	// ErrTeamForbidden rejects a member without team governance authority.
	ErrTeamForbidden = errors.New("team governance forbidden")
	// ErrTeamRevisionConflict prevents stale changes from overwriting newer state.
	ErrTeamRevisionConflict = errors.New("team revision conflict")
	// ErrTeamStateConflict rejects invalid lifecycle transitions.
	ErrTeamStateConflict = errors.New("team state conflict")
	// ErrLastTeamAdministrator prevents leaving a team without an available administrator.
	ErrLastTeamAdministrator = errors.New("last team administrator must transfer duties")
	// ErrInvalidTeam rejects invalid team names, reasons and mutation inputs.
	ErrInvalidTeam = errors.New("invalid team input")
)

// AvatarURLResolver resolves short-lived preview URLs for a batch of bound avatar asset IDs.
// Unavailable assets are omitted from the returned map so list and detail reads stay resilient.
type AvatarURLResolver func(context.Context, []uuid.UUID) map[uuid.UUID]string

func resolveBoundAvatarURLs(ctx context.Context, resolver AvatarURLResolver, assetIDs []*uuid.UUID) map[uuid.UUID]string {
	if resolver == nil || len(assetIDs) == 0 {
		return nil
	}
	seen := make(map[uuid.UUID]struct{}, len(assetIDs))
	ids := make([]uuid.UUID, 0, len(assetIDs))
	for _, id := range assetIDs {
		if id == nil || *id == uuid.Nil {
			continue
		}
		if _, ok := seen[*id]; ok {
			continue
		}
		seen[*id] = struct{}{}
		ids = append(ids, *id)
	}
	if len(ids) == 0 {
		return nil
	}
	return resolver(ctx, ids)
}

// Team contains current team facts; transports must omit the physical storage ID.
type Team struct {
	ID, ScopeID, PhysicalScopeID          uuid.UUID
	Name, Status, ActorRole               string
	Revision, MemberRevision, MemberCount int64
	InvitationEnabled, GovernanceBlocked  bool
	CreatedAt                             time.Time
	AvatarID                              *uuid.UUID
	AvatarURL                             string
}

// TeamMember contains the role-appropriate directory projection.
type TeamMember struct {
	UserID                uuid.UUID
	DisplayName, Role     string
	AvatarID              *uuid.UUID
	AvatarURL             string
	Email, Status, Source *string
	Revision              *int64
	JoinedAt              time.Time
	AccessAvailable       *bool
	LastTeamActivityAt    *time.Time
}

// TeamMemberState holds locked membership and current account eligibility.
type TeamMemberState struct {
	UserID           uuid.UUID
	Role, Status     string
	Revision         int64
	AccountAvailable bool
}

// TeamInvitationRevoker owns invalidation of identity invitations in a team transaction.
type TeamInvitationRevoker interface {
	RevokePendingTeamInvitations(context.Context, uuid.UUID, time.Time) error
}

// TeamActorAccess supplies identity checks and invitation invalidation on one transaction.
type TeamActorAccess interface {
	TeamInvitationRevoker
	NotifyTeamAccounts(context.Context, []uuid.UUID, time.Time) error
	CheckSession(context.Context, identity.Principal, func() time.Time) error
	CheckPlatformSession(context.Context, identity.Principal, func() time.Time) error
	CheckRecentSession(context.Context, identity.Principal, func() time.Time) error
}

// TeamTx keeps team, membership and receipt writes atomic under governance locks.
type TeamTx interface {
	RequireRecentAuthentication() error
	RequirePlatform() error
	LoadPlatformTeam(uuid.UUID) (PlatformTeam, error)
	QueryPlatformTeams(PlatformTeamFilter, PlatformTeamPosition) ([]PlatformTeam, error)
	SavePlatformTeam(PlatformTeam, int64, time.Time) error
	ValidateTeamAvatar(uuid.UUID) error
	BoundTeamAvatar(uuid.UUID, *uuid.UUID, bool) (TeamAvatarObject, error)
	Spaces() ([]Space, error)
	CreationEnabled() bool
	CreationCounts() (created, joined int64, err error)
	CreationReceipt(uuid.UUID, string) (Team, bool, error)
	SaveCreationReceipt(uuid.UUID, string, Team, time.Time) error
	InsertTeam(string, *uuid.UUID, time.Time) (Team, error)
	LoadTeam(uuid.UUID) (Team, error)
	SaveTeam(Team, int64, time.Time) error
	CanArchive(uuid.UUID) error
	CanRestore(uuid.UUID) error
	RevokePendingInvitations(uuid.UUID, time.Time) error
	Members(uuid.UUID, bool) ([]TeamMember, error)
	QueryMembers(uuid.UUID, bool, MemberFilter, MemberPosition) ([]TeamMember, error)
	Member(uuid.UUID, uuid.UUID) (TeamMemberState, error)
	AvailableAdmins(uuid.UUID) (int64, error)
	SaveMember(uuid.UUID, TeamMemberState, int64, time.Time) error
	Credits() TeamCreditBook
	AppendTeamEvent(uuid.UUID, *uuid.UUID, string, string, time.Time, ...map[string]string) error
}

// Space describes a selectable personal or team scope without physical storage keys.
type Space struct {
	ID               uuid.UUID
	Kind, Name, Role string
	TeamID           *uuid.UUID
	AvatarID         *uuid.UUID
	AvatarURL        string
	Writable         bool
	ReadOnlyReason   string
}

// SpaceDirectory includes the platform creation policy alongside the actor's scopes.
type SpaceDirectory struct {
	Items               []Space
	TeamCreationEnabled bool
}

// Spaces reads scopes and the creation policy in the same transaction.
func (s *Teams) Spaces(ctx context.Context, actor identity.Principal) (SpaceDirectory, error) {
	var result SpaceDirectory
	err := s.store.TeamTransaction(ctx, actor, s.now, func(tx TeamTx) error {
		items, err := tx.Spaces()
		if err != nil {
			return err
		}
		result = SpaceDirectory{Items: items, TeamCreationEnabled: tx.CreationEnabled()}
		return nil
	})
	if err == nil && s.avatarURLs != nil && len(result.Items) > 0 {
		ids := make([]*uuid.UUID, len(result.Items))
		for i := range result.Items {
			ids[i] = result.Items[i].AvatarID
		}
		urls := resolveBoundAvatarURLs(ctx, s.avatarURLs, ids)
		for i := range result.Items {
			if result.Items[i].AvatarID != nil {
				result.Items[i].AvatarURL = urls[*result.Items[i].AvatarID]
			}
		}
	}
	return result, err
}

// ChangeRole rechecks identity and never transfers ownership.
func (s *Teams) ChangeRole(ctx context.Context, actor identity.Principal, teamID, userID uuid.UUID, revision int64, role, reason string) error {
	reason = strings.TrimSpace(reason)
	if revision < 1 || !assignableRole(role) || !validTeamText(reason, 5, 500) {
		return ErrInvalidTeam
	}
	return s.store.TeamTransaction(ctx, actor, s.now, func(tx TeamTx) error {
		now := s.now().UTC()
		team, err := tx.LoadTeam(teamID)
		if err != nil {
			return err
		}
		if !team.ManagesTeam() {
			return ErrTeamForbidden
		}
		if team.Status != "active" || team.GovernanceBlocked {
			return ErrTeamStateConflict
		}
		if err := tx.RequireRecentAuthentication(); err != nil {
			return err
		}
		member, err := tx.Member(teamID, userID)
		if err != nil {
			return err
		}
		if !team.CanManageRole(member.Role) || !team.CanManageRole(role) {
			return ErrTeamForbidden
		}
		if member.Revision != revision {
			return ErrTeamRevisionConflict
		}
		if member.Status != "active" || !member.AccountAvailable {
			return ErrTeamStateConflict
		}
		if member.Role == role {
			return nil
		}
		if role != TeamAdmin {
			if err := preserveTeamAdministrator(tx, teamID, member, "removed"); err != nil {
				return err
			}
		}
		before := member.Role
		member.Role = role
		member.Revision++
		if err := tx.SaveMember(teamID, member, revision, now); err != nil {
			return err
		}
		return tx.AppendTeamEvent(teamID, &userID, "member.role_changed", reason, now, map[string]string{"previous_role": before, "role": role})
	})
}

// TeamStore binds current identity, settings and team state to one transaction.
type TeamStore interface {
	TeamTransaction(context.Context, identity.Principal, func() time.Time, func(TeamTx) error) error
}

// Teams implements team creation, directories and membership lifecycle.
type Teams struct {
	store      TeamStore
	now        func() time.Time
	avatarURLs AvatarURLResolver
}

// NewTeams injects the existing team store and server clock.
func NewTeams(store TeamStore, now func() time.Time) *Teams { return &Teams{store: store, now: now} }

// WithAvatarURLs binds a batch avatar URL resolver for team and space projections.
func (s *Teams) WithAvatarURLs(resolve AvatarURLResolver) *Teams {
	s.avatarURLs = resolve
	return s
}

func validTeamText(text string, minimum, maximum int) bool {
	if !utf8.ValidString(text) || utf8.RuneCountInString(text) < minimum || utf8.RuneCountInString(text) > maximum {
		return false
	}
	for _, r := range text {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

// Create atomically creates a team, its owner and its content scope.
func (s *Teams) Create(ctx context.Context, actor identity.Principal, key uuid.UUID, name string) (Team, error) {
	return s.CreateWithAvatar(ctx, actor, key, name, nil)
}

// CreateWithAvatar atomically validates and binds an optional normalized avatar.
func (s *Teams) CreateWithAvatar(ctx context.Context, actor identity.Principal, key uuid.UUID, name string, avatar *uuid.UUID) (Team, error) {
	name = strings.TrimSpace(name)
	if key == uuid.Nil || !validTeamText(name, 2, 50) || avatar != nil && *avatar == uuid.Nil {
		return Team{}, ErrInvalidTeam
	}
	payload, _ := json.Marshal([]any{name, avatar})
	sum := sha256.Sum256(payload)
	hash := hex.EncodeToString(sum[:])
	var result Team
	err := s.store.TeamTransaction(ctx, actor, s.now, func(tx TeamTx) error {
		now := s.now().UTC()
		prior, found, err := tx.CreationReceipt(key, hash)
		if err != nil {
			return err
		}
		if found {
			current, err := tx.LoadTeam(prior.ID)
			if err != nil {
				return err
			}
			result = current
			return nil
		}
		if !tx.CreationEnabled() {
			return ErrTeamCreationClosed
		}
		created, joined, err := tx.CreationCounts()
		if err != nil {
			return err
		}
		if created >= 5 || joined >= 20 {
			return ErrTeamCapacity
		}
		if avatar != nil {
			if err := tx.ValidateTeamAvatar(*avatar); err != nil {
				return err
			}
		}
		result, err = tx.InsertTeam(name, avatar, now)
		if err != nil {
			return err
		}
		if err := tx.AppendTeamEvent(result.ID, &actor.ID, "team.created", "", now); err != nil {
			return err
		}
		return tx.SaveCreationReceipt(key, hash, result, now)
	})
	return result, err
}

// Read exposes a team only to its current active members.
func (s *Teams) Read(ctx context.Context, actor identity.Principal, id uuid.UUID) (Team, error) {
	var result Team
	err := s.store.TeamTransaction(ctx, actor, s.now, func(tx TeamTx) error { var err error; result, err = tx.LoadTeam(id); return err })
	if err == nil && result.AvatarID != nil && s.avatarURLs != nil {
		result.AvatarURL = resolveBoundAvatarURLs(ctx, s.avatarURLs, []*uuid.UUID{result.AvatarID})[*result.AvatarID]
	}
	return result, err
}

// Members excludes email and governance fields for ordinary members.
// The active directory is bounded by the team's 100-seat capacity.
func (s *Teams) Members(ctx context.Context, actor identity.Principal, id uuid.UUID) ([]TeamMember, error) {
	var result []TeamMember
	err := s.store.TeamTransaction(ctx, actor, s.now, func(tx TeamTx) error {
		team, err := tx.LoadTeam(id)
		if err != nil {
			return err
		}
		result, err = tx.Members(id, team.ManagesTeam())
		return err
	})
	return result, err
}

// Rename applies a versioned team-name change by a current administrator.
func (s *Teams) Rename(ctx context.Context, actor identity.Principal, id uuid.UUID, revision int64, name string) (Team, error) {
	name = strings.TrimSpace(name)
	if !validTeamText(name, 2, 50) || revision < 1 {
		return Team{}, ErrInvalidTeam
	}
	var result Team
	err := s.store.TeamTransaction(ctx, actor, s.now, func(tx TeamTx) error {
		now := s.now().UTC()
		team, err := tx.LoadTeam(id)
		if err != nil {
			return err
		}
		if !team.ManagesTeam() {
			return ErrTeamForbidden
		}
		if team.Status != "active" || team.GovernanceBlocked {
			return ErrTeamStateConflict
		}
		if team.Revision != revision {
			return ErrTeamRevisionConflict
		}
		team.Name = name
		team.Revision++
		if err := tx.SaveTeam(team, revision, now); err != nil {
			return err
		}
		result = team
		return tx.AppendTeamEvent(id, nil, "team.updated", "", now)
	})
	return result, err
}

// ChangeMember suspends, restores or removes one membership without touching the account.
func (s *Teams) ChangeMember(ctx context.Context, actor identity.Principal, teamID, userID uuid.UUID, revision int64, action, reason string) error {
	reason = strings.TrimSpace(reason)
	if revision < 1 || !validTeamText(reason, 5, 500) || (action != "suspend" && action != "restore" && action != "remove") {
		return ErrInvalidTeam
	}
	return s.store.TeamTransaction(ctx, actor, s.now, func(tx TeamTx) error {
		now := s.now().UTC()
		team, err := tx.LoadTeam(teamID)
		if err != nil {
			return err
		}
		if !team.ManagesTeam() {
			return ErrTeamForbidden
		}
		if team.Status != "active" || team.GovernanceBlocked {
			return ErrTeamStateConflict
		}
		member, err := tx.Member(teamID, userID)
		if err != nil {
			return err
		}
		if member.Revision != revision {
			return ErrTeamRevisionConflict
		}
		if !team.CanManageRole(member.Role) {
			return ErrTeamForbidden
		}
		next := "removed"
		switch action {
		case "suspend":
			if member.Status != "active" {
				return ErrTeamStateConflict
			}
			next = "suspended"
		case "restore":
			if member.Status != "suspended" {
				return ErrTeamStateConflict
			}
			next = "active"
		case "remove":
			if member.Status == "removed" {
				return ErrTeamStateConflict
			}
		}
		if err := preserveTeamAdministrator(tx, teamID, member, next); err != nil {
			return err
		}
		previous := member.Status
		member.Status = next
		member.Revision++
		if err := tx.SaveMember(teamID, member, revision, now); err != nil {
			return err
		}
		return tx.AppendTeamEvent(teamID, &userID, "member."+action, reason, now, map[string]string{"previous_status": previous, "status": next})
	})
}

func preserveTeamAdministrator(tx TeamTx, team uuid.UUID, member TeamMemberState, next string) error {
	if member.Role == TeamOwner {
		return ErrLastTeamAdministrator
	}
	if member.Role == TeamAdmin && member.Status == "active" && member.AccountAvailable && next != "active" {
		count, err := tx.AvailableAdmins(team)
		if err != nil {
			return err
		}
		if count <= 1 {
			return ErrLastTeamAdministrator
		}
	}
	return nil
}

// Leave removes only the requesting membership and retains all team resources.
func (s *Teams) Leave(ctx context.Context, actor identity.Principal, id uuid.UUID, revision int64) error {
	if revision < 1 {
		return ErrInvalidTeam
	}
	return s.store.TeamTransaction(ctx, actor, s.now, func(tx TeamTx) error {
		now := s.now().UTC()
		if _, err := tx.LoadTeam(id); err != nil {
			return err
		}
		member, err := tx.Member(id, actor.ID)
		if err != nil {
			return err
		}
		if member.Revision != revision {
			return ErrTeamRevisionConflict
		}
		if err := preserveTeamAdministrator(tx, id, member, "removed"); err != nil {
			return err
		}
		member.Status = "removed"
		member.Revision++
		if err := tx.SaveMember(id, member, revision, now); err != nil {
			return err
		}
		return tx.AppendTeamEvent(id, &actor.ID, "member.left", "", now, map[string]string{"previous_status": "active", "status": "removed"})
	})
}

// Archive switches the team to read-only after checking pending work and transfers.
func (s *Teams) Archive(ctx context.Context, actor identity.Principal, id uuid.UUID, revision int64, reason string) error {
	return s.lifecycle(ctx, actor, id, revision, reason, "archived", nil)
}

// Restore reopens only an archived team; platform suspension is independent.
func (s *Teams) Restore(ctx context.Context, actor identity.Principal, id uuid.UUID, revision int64, reason string) error {
	return s.lifecycle(ctx, actor, id, revision, reason, "active", nil)
}

// SetInvitations changes the current team's invitation policy.
func (s *Teams) SetInvitations(ctx context.Context, actor identity.Principal, id uuid.UUID, revision int64, enabled bool) error {
	return s.lifecycle(ctx, actor, id, revision, "", "", &enabled)
}
func (s *Teams) lifecycle(ctx context.Context, actor identity.Principal, id uuid.UUID, revision int64, reason, status string, invites *bool) error {
	reason = strings.TrimSpace(reason)
	if revision < 1 || (invites == nil && !validTeamText(reason, 5, 500)) {
		return ErrInvalidTeam
	}
	return s.store.TeamTransaction(ctx, actor, s.now, func(tx TeamTx) error {
		now := s.now().UTC()
		team, err := tx.LoadTeam(id)
		if err != nil {
			return err
		}
		if !team.ManagesTeam() {
			return ErrTeamForbidden
		}
		if team.GovernanceBlocked {
			return ErrTeamStateConflict
		}
		if team.Revision != revision {
			return ErrTeamRevisionConflict
		}
		action := "team.settings_changed"
		diff := map[string]string{}
		if invites == nil {
			if team.ActorRole != TeamOwner {
				return ErrTeamForbidden
			}
			if err := tx.RequireRecentAuthentication(); err != nil {
				return err
			}
			if (status == "archived" && team.Status != "active") || (status == "active" && team.Status != "archived") {
				return ErrTeamStateConflict
			}
			if status == "archived" {
				if err := tx.CanArchive(id); err != nil {
					return err
				}
			}
			if status == "active" {
				if err := tx.CanRestore(id); err != nil {
					return err
				}
			}
			action = "team.restored"
			if status == "archived" {
				action = "team.archived"
			}
			diff["previous_status"], diff["status"] = team.Status, status
			team.Status = status
		} else {
			if team.Status != "active" {
				return ErrTeamStateConflict
			}
			if !*invites {
				if err := tx.RevokePendingInvitations(id, now); err != nil {
					return err
				}
			}
			diff["previous_invitation_enabled"], diff["invitation_enabled"] = strconv.FormatBool(team.InvitationEnabled), strconv.FormatBool(*invites)
			team.InvitationEnabled = *invites
		}
		team.Revision++
		if err := tx.SaveTeam(team, revision, now); err != nil {
			return err
		}
		return tx.AppendTeamEvent(id, nil, action, reason, now, diff)
	})
}

// TeamAvatarAccess validates a normalized image owned by the acting administrator.
type TeamAvatarAccess interface {
	ReadBoundAvatar(context.Context, uuid.UUID) (mediadomain.ObjectRef, error)
	Validate(context.Context, uuid.UUID, uuid.UUID) error
}
