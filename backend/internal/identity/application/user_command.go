package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
)

// UserCommandReceipt proves an exact account mutation committed with its audit and mail.
type UserCommandReceipt struct {
	RequestID   uuid.UUID `json:"request_id"`
	TargetID    uuid.UUID `json:"target_id"`
	Action      string    `json:"action"`
	RequestHash string    `json:"-"`
}

func userCommandHash(target uuid.UUID, revision int64, reason, action string) string {
	body, _ := json.Marshal([]any{target, revision, reason, action})
	digest := sha256.Sum256(body)
	return hex.EncodeToString(digest[:])
}

// ExecuteUserCommand preserves individual authorization and revision boundaries during bulk work.
func (s *Governance) ExecuteUserCommand(ctx context.Context, actor Principal, target uuid.UUID, revision int64, reason, action string, key uuid.UUID) error {
	return s.ExecuteUserBatch(ctx, actor, []BatchTarget{{ID: target, Revision: revision, RequestID: key}}, reason, action)
}

// ExecuteUserBatch commits user changes, command receipts and audit events together.
func (s *Governance) ExecuteUserBatch(ctx context.Context, actor Principal, targets []BatchTarget, reason, action string) error {
	keys := map[uuid.UUID]bool{}
	for _, item := range targets {
		if item.ID == actor.ID || item.RequestID == uuid.Nil || keys[item.RequestID] {
			return ErrInvalidGovernance
		}
		keys[item.RequestID] = true
	}
	switch action {
	case "disable", "enable", "revoke_sessions", "delete":
	default:
		return ErrInvalidGovernance
	}
	return s.mutateAccounts(ctx, actor, targets, reason, UserGovernanceChange{Action: action}, nil)
}

// UserCommandReceipt reads only the actor's original command under current platform authority.
func (s *Governance) UserCommandReceipt(ctx context.Context, actor Principal, target, request uuid.UUID) (UserCommandReceipt, error) {
	var out UserCommandReceipt
	if target == uuid.Nil || request == uuid.Nil {
		return out, ErrInvalidGovernance
	}
	err := s.store.GovernanceTransaction(ctx, actor, false, s.now, func(tx GovernanceTx) error {
		if err := tx.RequirePlatform(); err != nil {
			return err
		}
		r, found, err := tx.ReadUserCommand(request)
		if err != nil {
			return err
		}
		if !found || r.TargetID != target {
			return domain.ErrUserNotFound
		}
		out = r
		return nil
	})
	return out, err
}

// CheckBatchReceipts verifies every receipt under the current administrator's authority.
func (s *Governance) CheckBatchReceipts(ctx context.Context, actor Principal, targets []BatchTarget, action string) error {
	ordered, err := LockOrder(targets)
	if err != nil {
		return err
	}
	return s.store.GovernanceTransaction(ctx, actor, false, s.now, func(tx GovernanceTx) error {
		if err := tx.RequirePlatform(); err != nil {
			return err
		}
		for _, item := range ordered {
			r, found, err := tx.ReadUserCommand(item.RequestID)
			if err != nil {
				return err
			}
			if !found || r.TargetID != item.ID || r.Action != action || r.RequestID != item.RequestID {
				return domain.ErrUserNotFound
			}
		}
		return nil
	})
}
