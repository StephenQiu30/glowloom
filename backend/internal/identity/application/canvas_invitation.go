package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
)

const invitationLifetime = 48 * time.Hour

// CanvasInvitationDestination is the authorized routing identity, never document content.
type CanvasInvitationDestination struct {
	CanvasID  uuid.UUID `json:"canvas_id"`
	ProjectID uuid.UUID `json:"project_id"`
	ScopeID   uuid.UUID `json:"scope_id"`
}

// CanvasInvitationTarget identifies a team-owned canvas within its workspace.
type CanvasInvitationTarget struct {
	CanvasInvitationDestination
	TeamID uuid.UUID
}

// CanvasInvitationAccess is supplied by the canvas owner and shares the governance transaction.
type CanvasInvitationAccess func(ctx context.Context, actor Principal, canvas uuid.UUID, authorize bool) (CanvasInvitationTarget, error)

type canvasInvitationTx interface {
	InvitationTx
	CanvasInvitationTarget(context.Context, Principal, uuid.UUID, bool) (CanvasInvitationTarget, error)
	ReserveCanvasInvitation(string, uuid.UUID, time.Time) error
}

type canvasInvitationTeam interface {
	TeamInvitationGateway
	ActiveInvitationMember(team, user uuid.UUID) (bool, error)
}

type invitationEnvelopeReader interface {
	Open(uuid.UUID, string, []byte) ([]byte, error)
}

// CanvasInvitationLink is returned only to the authorized issuer from an explicit link action.
type CanvasInvitationLink struct {
	ID        uuid.UUID `json:"id"`
	ExpiresAt time.Time `json:"expires_at"`
	URL       string    `json:"url"`
}

// CanvasInvitationAcceptance distinguishes an accepted membership from an unavailable destination.
type CanvasInvitationAcceptance struct {
	CanvasInvitationDestination
	TeamID    uuid.UUID `json:"team_id"`
	Available bool      `json:"available"`
}

// ErrCanvasInvitationTarget indicates that the original canvas is no longer available.
var ErrCanvasInvitationTarget = errors.New("canvas invitation target unavailable")

// ErrCanvasInvitationTeamCapacity means the team or recipient has reached a membership limit.
var ErrCanvasInvitationTeamCapacity = errors.New("canvas invitation membership limit")

func (i Invitation) canvasTarget() CanvasInvitationTarget {
	return CanvasInvitationTarget{
		CanvasInvitationDestination: CanvasInvitationDestination{CanvasID: *i.CanvasID, ProjectID: *i.ProjectID, ScopeID: *i.ScopeID},
		TeamID:                      *i.TeamID,
	}
}

// CreateCanvasInvitation issues or replays an invitation for the specified team canvas.
func (s *Governance) CreateCanvasInvitation(ctx context.Context, a Principal, key, canvas uuid.UUID, email string) (Invitation, string, error) {
	var out Invitation
	var token string
	normalized, err := domain.NormalizeEmail(email)
	if err != nil || key == uuid.Nil || canvas == uuid.Nil {
		return out, "", ErrInvalidGovernance
	}
	hash := sha256.Sum256([]byte("canvas:" + canvas.String() + ":" + normalized))
	err = s.store.GovernanceTransaction(ctx, a, false, s.now, func(base GovernanceTx) error {
		tx, ok := base.(canvasInvitationTx)
		gateway, teamOK := base.TeamGovernance().(canvasInvitationTeam)
		if !ok || !teamOK || s.protector == nil {
			return ErrGovernanceConflict
		}
		target, err := tx.CanvasInvitationTarget(ctx, a, canvas, false)
		if err != nil {
			return err
		}
		if err = gateway.AuthorizeInvitations(target.TeamID, a.ID); err != nil {
			return err
		}
		if _, err = gateway.CheckInvitation(target.TeamID, a.ID, "", "member"); err != nil {
			return err
		}
		locked, err := tx.CanvasInvitationTarget(ctx, a, canvas, true)
		if err != nil {
			return err
		}
		if locked != target {
			return ErrCanvasInvitationTarget
		}
		now := s.now().UTC()
		requestHash := hex.EncodeToString(hash[:])
		prior, found, err := tx.InvitationReceipt(key, requestHash)
		if err != nil {
			return err
		}
		if found {
			out = prior
			token, err = s.canvasInvitationToken(prior, a, locked, now)
			return err
		}
		const role = "member"
		membership, err := gateway.CheckInvitation(target.TeamID, a.ID, normalized, role)
		if err != nil {
			return err
		}
		if err := tx.ReserveCanvasInvitation(normalized, target.TeamID, now); err != nil {
			return err
		}
		member := role
		out = Invitation{ID: uuid.New(), Kind: "team", TeamID: &target.TeamID, EmailKey: normalized, TeamRole: &member, InviterID: a.ID,
			Status: "pending", Revision: 1, CreatedAt: now, ExpiresAt: now.Add(invitationLifetime), MembershipRevision: membership,
			CanvasID: &canvas, ProjectID: &target.ProjectID, ScopeID: &target.ScopeID, LinkKeyID: s.protector.KeyID()}
		token, err = newInvitationToken()
		if err != nil {
			return err
		}
		sum := sha256.Sum256([]byte(token))
		out.TokenHash = sum[:]
		out.LinkSecret, err = s.protector.Seal(out.ID, []byte(token))
		if err != nil {
			return err
		}
		if err = tx.InsertInvitation(out); err != nil {
			return err
		}
		if err = tx.AppendGovernanceEvent(nil, &target.TeamID, "invitation.created", "", now); err != nil {
			return err
		}
		return tx.SaveInvitationReceipt(key, requestHash, out, now)
	})
	if err != nil {
		return Invitation{}, "", err
	}
	return out, token, nil
}

// ReadCanvasInvitationLink returns the link for an open invitation owned by the caller.
func (s *Governance) ReadCanvasInvitationLink(ctx context.Context, a Principal, canvas, id uuid.UUID) (Invitation, string, error) {
	var out Invitation
	var token string
	err := s.store.GovernanceTransaction(ctx, a, false, s.now, func(base GovernanceTx) error {
		tx, ok := base.(canvasInvitationTx)
		gateway, teamOK := base.TeamGovernance().(canvasInvitationTeam)
		if !ok || !teamOK {
			return ErrGovernanceConflict
		}
		var err error
		out, err = tx.Invitation(id, nil)
		if err != nil {
			return err
		}
		if out.CanvasID == nil || *out.CanvasID != canvas || out.InviterID != a.ID {
			return ErrProofInvalid
		}
		if _, err = gateway.CheckInvitation(*out.TeamID, a.ID, "", "member"); err != nil {
			return err
		}
		target, err := tx.CanvasInvitationTarget(ctx, a, canvas, true)
		if err != nil {
			return err
		}
		token, err = s.canvasInvitationToken(out, a, target, s.now().UTC())
		return err
	})
	if err != nil {
		return Invitation{}, "", err
	}
	return out, token, nil
}

func (s *Governance) canvasInvitationToken(i Invitation, a Principal, target CanvasInvitationTarget, now time.Time) (string, error) {
	if i.CanvasID == nil || i.canvasTarget() != target || i.InviterID != a.ID || i.Status != "pending" || !now.Before(i.ExpiresAt) {
		return "", ErrProofInvalid
	}
	reader, ok := s.protector.(invitationEnvelopeReader)
	if !ok {
		return "", ErrRegistrationUnavailable
	}
	value, err := reader.Open(i.ID, i.LinkKeyID, i.LinkSecret)
	if err != nil {
		return "", ErrRegistrationUnavailable
	}
	defer clear(value)
	return string(value), nil
}

// AcceptCanvasInvitation accepts an invitation and resolves the recipient's canvas access.
func (s *Governance) AcceptCanvasInvitation(ctx context.Context, a Principal, token string) (CanvasInvitationAcceptance, error) {
	var out CanvasInvitationAcceptance
	if len(token) != 43 {
		return out, ErrProofInvalid
	}
	hash := sha256.Sum256([]byte(token))
	err := s.store.GovernanceTransaction(ctx, a, false, s.now, func(base GovernanceTx) error {
		tx, ok := base.(canvasInvitationTx)
		gateway, teamOK := base.TeamGovernance().(canvasInvitationTeam)
		if !ok || !teamOK {
			return ErrGovernanceConflict
		}
		i, err := tx.Invitation(uuid.Nil, hash[:])
		if err != nil {
			return err
		}
		now := s.now().UTC()
		if i.CanvasID == nil || !now.Before(i.ExpiresAt) || (i.Status != "pending" && i.Status != "accepted") {
			return ErrProofInvalid
		}
		if tx.Actor().Email != i.EmailKey {
			return ErrInvitationRecipientMismatch
		}
		target := i.canvasTarget()
		out.TeamID = target.TeamID
		if i.Status == "accepted" {
			if i.AcceptedUserID == nil || *i.AcceptedUserID != a.ID {
				return ErrProofInvalid
			}
			current, err := tx.CanvasInvitationTarget(ctx, a, target.CanvasID, true)
			if err != nil && !errors.Is(err, ErrCanvasInvitationTarget) && !errors.Is(err, ErrForbidden) {
				return err
			}
			if err == nil && current == target {
				out.CanvasInvitationDestination, out.Available = target.CanvasInvitationDestination, true
			}
			return nil
		}
		source, err := tx.User(i.InviterID)
		if err != nil {
			return err
		}
		if source.Status != domain.StatusActive || source.EmailVerifiedAt.IsZero() {
			return ErrForbidden
		}
		if _, err = gateway.CheckInvitation(target.TeamID, source.ID, "", "member"); err != nil {
			return err
		}
		existing, err := gateway.ActiveInvitationMember(target.TeamID, a.ID)
		if err != nil {
			return err
		}
		if !existing {
			if err = gateway.AcceptInvitation(i, a.ID, now); err != nil {
				return err
			}
		}
		// Authorize after the tentative membership write, but before it commits.
		current, err := tx.CanvasInvitationTarget(ctx, a, target.CanvasID, true)
		if err != nil {
			return err
		}
		if current != target {
			return ErrCanvasInvitationTarget
		}
		i.Status, i.AcceptedUserID = "accepted", &a.ID
		i.Revision++
		if err = tx.SaveInvitation(i, now); err != nil {
			return err
		}
		if err = tx.AppendGovernanceEvent(&a.ID, &target.TeamID, "invitation.accepted", "", now); err != nil {
			return err
		}
		if err = s.notify(tx, source.Email, "account_governance", now); err != nil {
			return err
		}
		out.CanvasInvitationDestination, out.Available = target.CanvasInvitationDestination, true
		return nil
	})
	return out, err
}

// SealCanvasInvitationFlow retains a valid proof across the site's authentication pages.
func (s *Governance) SealCanvasInvitationFlow(ctx context.Context, id uuid.UUID, token string) ([]byte, error) {
	preview, err := s.PublicInvitationPreview(ctx, token)
	if err != nil {
		return nil, err
	}
	if !preview.CanvasInvitation || s.protector == nil {
		return nil, ErrProofInvalid
	}
	expires := s.now().Add(30 * time.Minute).Unix()
	payload := []byte(strconv.FormatInt(expires, 10) + "." + token)
	defer clear(payload)
	return s.protector.Seal(id, payload)
}

// OpenCanvasInvitationFlow reconstitutes the proof only for the matching flow cookie.
func (s *Governance) OpenCanvasInvitationFlow(id uuid.UUID, sealed []byte) (string, error) {
	reader, ok := s.protector.(invitationEnvelopeReader)
	if !ok || len(sealed) > 200 {
		return "", ErrProofInvalid
	}
	payload, err := reader.Open(id, s.protector.KeyID(), sealed)
	if err != nil {
		return "", ErrProofInvalid
	}
	defer clear(payload)
	when, token, ok := strings.Cut(string(payload), ".")
	expires, err := strconv.ParseInt(when, 10, 64)
	if !ok || err != nil || !s.now().Before(time.Unix(expires, 0)) || len(token) != 43 {
		return "", ErrProofInvalid
	}
	return token, nil
}
