package postgres

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type gatewayGrant struct {
	RequestID    uuid.UUID        `gorm:"column:request_id;primaryKey"`
	ReleaseID    uuid.UUID        `gorm:"column:release_id"`
	Strategy     string           `gorm:"column:strategy"`
	MaxAttempts  int              `gorm:"column:max_attempts"`
	SnapshotHash string           `gorm:"column:snapshot_hash"`
	Members      platformdb.JSONB `gorm:"column:members"`
	Deadline     time.Time        `gorm:"column:deadline;->"`
}

func (gatewayGrant) TableName() string { return "ai.gateway_grant" }

type gatewayProof struct {
	AttemptID uuid.UUID `gorm:"column:attempt_id;primaryKey"`
	Kind      string    `gorm:"column:kind"`
	Reason    string    `gorm:"column:reason"`
}

func (gatewayProof) TableName() string { return "ai.gateway_failure_proof" }

type grantMember struct {
	ID           uuid.UUID `json:"id"`
	CredentialID uuid.UUID `json:"credential_id"`
	KeyID        string    `json:"key_id"`
	Group        string    `json:"group"`
	Priority     int       `json:"priority"`
	Preference   int       `json:"preference"`
	RPM          int32     `json:"rpm"`
	Concurrency  int32     `json:"concurrency"`
}

// The frozen grant contains no API keys and cannot by itself send a request.
func (s *Store) reserveGatewayPlan(ctx context.Context, c domain.Call, output int64) (AgentDispatchPlan, error) {
	_, plan, err := s.reserveAuthorized(ctx, c, output)
	return plan, err
}

func (s *Store) reserveAuthorized(ctx context.Context, c domain.Call, output int64) (application.Dispatch, AgentDispatchPlan, error) {
	var out AgentDispatchPlan
	var dispatch application.Dispatch
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		scoped := *s
		scoped.db = tx
		d, err := scoped.reserveDispatch(ctx, c, true)
		if err != nil {
			return err
		}
		dispatch = d
		if !d.Send {
			if c.Origin == "sdk" {
				return nil
			}
			return domain.ErrConflict
		}
		policy, err := currentGatewayPolicy(tx, c.Model.Release.ID)
		if err != nil {
			return err
		}
		candidates, err := eligibleGatewayMembers(tx, c.Model, d.Route, policy)
		if err != nil {
			return err
		}
		members := make([]grantMember, 0, len(candidates))
		for i := range candidates {
			r := &candidates[i].Route
			r.Ciphertext = nil
			members = append(members, grantMember{ID: candidates[i].MemberReleaseID, CredentialID: r.Credential, KeyID: r.KeyID, Group: r.Group, Priority: r.Priority, Preference: candidates[i].Preference, RPM: r.RPMLimit, Concurrency: r.MaxConcurrency})
		}
		hash := domain.Digest(mustJSON([]any{c.ID, c.Hash, policy.Strategy, policy.MaxAttempts, members}))
		grant := gatewayGrant{RequestID: c.ID, ReleaseID: c.Model.Release.ID, SnapshotHash: hash, Strategy: policy.Strategy, MaxAttempts: min(policy.MaxAttempts, len(candidates)), Members: platformdb.MarshalJSONB(members, "[]")}
		if err := tx.Create(&grant).Error; err != nil {
			return err
		}
		out = AgentDispatchPlan{Model: c.Model, FreezeID: c.ID, MaxOutputTokens: output, DeadlineMS: time.Until(c.Deadline).Milliseconds(), Candidates: candidates, SnapshotHash: hash, Strategy: policy.Strategy, MaxAttempts: grant.MaxAttempts}
		return nil
	})
	return dispatch, out, err
}

// AttemptApproval binds the previous failure and the current member to a single grant.
type AttemptApproval struct {
	RequestID, Scope, Run, Project, MemberReleaseID, LeaseID, PreviousAttemptID uuid.UUID
	Number                                                                      int
	SnapshotHash, PreviousReason                                                string
}

type gatewayAttempt struct {
	ID              uuid.UUID        `gorm:"column:id;primaryKey"`
	RequestID       uuid.UUID        `gorm:"column:request_id"`
	Number          int              `gorm:"column:number"`
	RouteID         uuid.UUID        `gorm:"column:route_id"`
	CredentialID    uuid.UUID        `gorm:"column:credential_id"`
	QuotaGroup      string           `gorm:"column:quota_group"`
	Contract        platformdb.JSONB `gorm:"column:contract"`
	ReleaseID       uuid.UUID        `gorm:"column:release_id"`
	State           string           `gorm:"column:state"`
	MemberReleaseID *uuid.UUID       `gorm:"column:member_release_id"`
	LeaseID         uuid.UUID        `gorm:"column:lease_id"`
	ApprovalHash    string           `gorm:"column:approval_hash"`
}

func (gatewayAttempt) TableName() string { return "ai.attempt" }

func pinnedMember(g gatewayGrant, id uuid.UUID) (grantMember, error) {
	var members []grantMember
	if json.Unmarshal(g.Members, &members) != nil {
		return grantMember{}, domain.ErrInvalid
	}
	for _, m := range members {
		if m.ID == id {
			return m, nil
		}
	}
	return grantMember{}, domain.ErrForbidden
}

func previousFailure(tx *gorm.DB, in AttemptApproval, prev gatewayAttempt, next domain.Route) error {
	if in.Number != 2 || prev.ID != in.PreviousAttemptID || prev.CredentialID == next.Credential || prev.State != "sending" {
		return domain.ErrConflict
	}
	proof := gatewayProof{AttemptID: prev.ID, Reason: in.PreviousReason}
	switch in.PreviousReason {
	case "provider_connect_failed", "gateway_circuit_open":
		proof.Kind = "not_sent"
	case "provider_rate_limited", "provider_quota_exhausted":
		if prev.QuotaGroup == next.Group {
			return domain.ErrConflict
		}
		proof.Kind = "rejected"
	case "provider_auth_failed":
		proof.Kind = "rejected"
	default:
		return domain.ErrConflict
	}
	q := tx.Model(&gatewayAttempt{}).Where("id=? AND request_id=? AND state='sending' AND receipt IS NULL", prev.ID, in.RequestID).
		Updates(map[string]any{"state": "not_sent", "received_at": gorm.Expr("clock_timestamp()"), "transport_failed": proof.Kind == "not_sent"})
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 {
		return domain.ErrConflict
	}
	return tx.Create(&proof).Error
}

// ApproveGatewayAttempt serializes claims on the request row. Replaying the
// same lease can only recover that approval, never acquire another send.
func (s *Store) ApproveGatewayAttempt(ctx context.Context, in AttemptApproval) (AgentDispatchCandidate, error) {
	var out AgentDispatchCandidate
	if in.RequestID == uuid.Nil || in.LeaseID == uuid.Nil || in.Scope == uuid.Nil || in.MemberReleaseID == uuid.Nil || in.Number < 1 || in.Number > 2 || len(in.SnapshotHash) != 64 ||
		(in.Number == 1 && (in.PreviousAttemptID != uuid.Nil || in.PreviousReason != "")) {
		return out, domain.ErrInvalid
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, in.Scope, in.Project, false); err != nil {
			return err
		}
		origin := agentGatewayOrigin
		if s.grant != uuid.Nil {
			if !s.approvedSDK || in.Run != s.grant {
				return domain.ErrForbidden
			}
			origin = "sdk"
		}
		var g gatewayGrant
		q := tx.Table("ai.gateway_grant AS g").Select("g.*,r.deadline").
			Joins("JOIN ai.request r ON r.id=g.request_id JOIN ai.quote_snapshot qs ON qs.request_id=r.id").
			Where("r.id=? AND r.scope_id=? AND r.actor_id=? AND qs.org_id=? AND r.origin=? AND r.state='sending' AND r.deadline>clock_timestamp()", in.RequestID, in.Scope, s.actor.ID, s.actor.OrgID, origin).
			Where("r.run_id IS NOT DISTINCT FROM ?::uuid AND r.project_id IS NOT DISTINCT FROM ?::uuid", nullable(in.Run), nullable(in.Project)).
			Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "r", Raw: true}}).Scan(&g)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 || g.SnapshotHash != in.SnapshotHash || in.Number > g.MaxAttempts {
			return domain.ErrConflict
		}
		member, err := pinnedMember(g, in.MemberReleaseID)
		if err != nil {
			return err
		}
		model, r, err := loadMemberPlan(tx, g.ReleaseID, member.ID, planAdmission)
		if err != nil {
			return err
		}
		if origin == "sdk" {
			if _, err := s.checkGrant(tx, domain.Call{Scope: in.Scope, Run: in.Run, Origin: origin, Model: model}); err != nil {
				return err
			}
		}
		// The grant identifies the actual candidates and limits of this
		// request. Edits never rewrite it. Removing a member prevents a new send.
		var removed int64
		if err := tx.Table("ai.gateway_policy p").Where("p.release_id=? AND NOT EXISTS (SELECT FROM ai.gateway_policy_member m WHERE m.release_id=p.release_id AND m.member_release_id=?)", g.ReleaseID, member.ID).Count(&removed).Error; err != nil {
			return err
		}
		if removed != 0 || member.CredentialID != r.Credential || member.Group != r.Group || member.KeyID != r.KeyID || member.Concurrency != r.MaxConcurrency || member.RPM != r.RPMLimit {
			return domain.ErrConflict
		}
		r.Priority = member.Priority
		digest := domain.Digest(mustJSON(in))
		var latest gatewayAttempt
		prior := tx.Where("request_id=?", in.RequestID).Order("number DESC").Limit(1).Find(&latest)
		if prior.Error != nil {
			return prior.Error
		}
		out = AgentDispatchCandidate{MemberReleaseID: member.ID, Preference: member.Preference, Route: r, Concurrency: r.MaxConcurrency, RequestsPerMin: r.RPMLimit, ValidForMS: time.Until(g.Deadline).Milliseconds(), PurchaseID: model.Release.PurchaseVersionID}
		if out.ValidForMS <= 0 {
			return domain.ErrConflict
		}
		if latest.Number == in.Number {
			if latest.ApprovalHash != digest || latest.State != "sending" {
				return domain.ErrConflict
			}
			out.Attempt = latest.ID
			return nil
		}
		if in.Number != latest.Number+1 {
			return domain.ErrConflict
		}
		if in.Number > 1 {
			if err := previousFailure(tx, in, latest, r); err != nil {
				return err
			}
		}
		a := gatewayAttempt{ID: uuid.New(), RequestID: in.RequestID, Number: in.Number, RouteID: r.ID, CredentialID: r.Credential,
			QuotaGroup: r.Group, Contract: platformdb.MarshalJSONB(r, "{}"), ReleaseID: g.ReleaseID, State: "sending", LeaseID: in.LeaseID, ApprovalHash: digest}
		if member.ID != g.ReleaseID {
			a.MemberReleaseID = &member.ID
		}
		if model.Protocol != "chat" {
			return domain.ErrForbidden
		}
		if err := tx.Create(&a).Error; err != nil {
			return err
		}
		out.Attempt = a.ID
		return nil
	})
	if err != nil {
		return AgentDispatchCandidate{}, err
	}
	return out, nil
}

// resolveUnclaimedGrant verifies a durable release without writing when asked
// for VerifyGrantRelease. Otherwise it may close a v2 freeze if no credential was
// approved. Authorization also locks the request, so the zero-attempt check
// remains true until commit. A lost approval response is never a refund.
func (s *Store) resolveUnclaimedGrant(ctx context.Context, id uuid.UUID, report *AgentDispatchSettleInput) (bool, error) {
	var row struct {
		Actor, Scope, Org, Project, Run uuid.UUID
		InputHash, Origin               string
	}
	q := s.db.WithContext(ctx).Table("ai.gateway_grant g").Select("r.actor_id actor,r.scope_id scope,qs.org_id org,r.project_id project,r.run_id run,r.input_hash,r.origin").
		Joins("JOIN ai.request r ON r.id=g.request_id JOIN ai.quote_snapshot qs ON qs.request_id=r.id").
		Where("r.id=? AND r.origin IN ?", id, []string{agentGatewayOrigin, "sdk"})
	verifyOnly := report != nil && report.ErrorCode == VerifyGrantRelease
	if report != nil {
		q = q.Where("r.origin=?", agentGatewayOrigin)
		if verifyOnly {
			q = q.Where("r.state = ? AND NOT EXISTS(SELECT FROM ai.attempt a WHERE a.request_id=r.id)", "released")
		}
	} else {
		q = q.Where("r.state='sending' AND r.deadline+interval '15 seconds'<=clock_timestamp() AND NOT EXISTS(SELECT FROM ai.attempt a WHERE a.request_id=r.id)")
	}
	q = q.Scan(&row)
	if q.Error != nil || q.RowsAffected == 0 {
		return false, q.Error
	}
	if report != nil && (report.DispatchID != id || report.Actor != row.Actor || s.actor.ID != row.Actor || s.actor.OrgID != row.Org || report.Scope != row.Scope || report.Project != row.Project || report.Run != row.Run) {
		return true, domain.ErrForbidden
	}
	// A read-only check ends before the account lock and any mutation. An
	// unconfirmed grant stays pending even when the send window has elapsed.
	if verifyOnly {
		return true, nil
	}
	closed := false
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockAccountRow(tx, row.Scope); err != nil {
			return err
		}
		if err := lockRequestRow(tx, id); err != nil {
			return err
		}
		var n int64
		if err := tx.Model(&gatewayAttempt{}).Where("request_id=?", id).Count(&n).Error; err != nil {
			return err
		}
		if n != 0 {
			if report == nil {
				return nil
			}
			return domain.ErrConflict
		}
		record, err := scanRecord(tx, id)
		if err != nil {
			return err
		}
		closed = true
		if record.State == "released" {
			return nil
		}
		if record.State != "sending" {
			return domain.ErrConflict
		}
		return releaseHeld(tx, domain.Call{ID: id, Scope: row.Scope, Actor: row.Actor, Project: row.Project, Run: row.Run, Hash: row.InputHash, Origin: row.Origin}, &record)
	})
	return closed, err
}
