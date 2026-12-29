package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// WithApprovedSDK enables deferred credential resolution for SDK text calls
// when a standalone gateway with an authenticated approval callback is wired.
func (s *Store) WithApprovedSDK() *Store { bound := *s; bound.approvedSDK = true; return &bound }

func (s *Store) reserveSDK(ctx context.Context, c domain.Call) (application.Dispatch, error) {
	if c.Run == uuid.Nil || c.Run != s.grant {
		return application.Dispatch{}, domain.ErrForbidden
	}
	d, plan, err := s.reserveAuthorized(ctx, c, c.TextQuote.OutputLimit)
	if err != nil {
		return application.Dispatch{}, err
	}
	if !d.Send {
		return d, nil
	}
	plan.Authority = s
	d.Pool = &plan
	// The outward protocol uses the public alias. The actual route is loaded
	// from the committed attempt separately, immediately before metering.
	d.Route = domain.Route{Protocol: c.Model.Protocol, UpstreamModel: c.Model.Name}
	return d, nil
}

// SDKApproval resolves the principal from the original grant, never from a
// claimed service identity. Recheck revocation under a lock before releasing a key.
func SDKApproval(ctx context.Context, tx *gorm.DB, request, grant uuid.UUID) (Integration, uuid.UUID, error) {
	var data struct {
		Actor                       platformdb.JSONB
		ScopeID, ProjectID, ActorID uuid.UUID
	}
	q := tx.WithContext(ctx).Table("ai.integration_grant AS g").
		Select("g.actor,r.scope_id,r.project_id,r.actor_id").
		Joins("JOIN ai.request r ON r.scope_id=g.scope_id AND r.run_id=g.id AND r.origin='sdk'").
		Joins("JOIN ai.gateway_grant a ON a.request_id=r.id").
		Where("g.id=? AND r.id=? AND NOT g.revoked AND g.expires_at>clock_timestamp() AND g.model_ids @> jsonb_build_array(r.model_id::text)", grant, request).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "g", Raw: true}}).Scan(&data)
	if q.Error != nil {
		return Integration{}, uuid.Nil, q.Error
	}
	out := Integration{ID: grant, Scope: data.ScopeID}
	if q.RowsAffected != 1 || json.Unmarshal(data.Actor, &out.Actor) != nil || out.Actor.ID != data.ActorID {
		return Integration{}, uuid.Nil, domain.ErrForbidden
	}
	return out, data.ProjectID, nil
}

// ApprovedRoute only accepts evidence from the latest approved attempt for
// this SDK request. Purchase rates are read from its frozen contract.
func (s *Store) ApprovedRoute(ctx context.Context, request, attempt uuid.UUID) (domain.Route, time.Time, error) {
	var data struct {
		ID        uuid.UUID
		Contract  platformdb.JSONB
		StartedAt time.Time
	}
	q := s.db.WithContext(ctx).Table("ai.attempt AS a").Select("a.id,a.contract,a.started_at").
		Joins("JOIN ai.request r ON r.id=a.request_id").
		Where("a.request_id=? AND a.state='sending' AND a.lease_id IS NOT NULL AND r.origin='sdk' AND r.actor_id=? AND r.run_id=?", request, s.actor.ID, s.grant).
		Order("a.number DESC").Limit(1).Scan(&data)
	var route domain.Route
	if q.Error != nil {
		return route, time.Time{}, q.Error
	}
	if q.RowsAffected != 1 || data.ID != attempt || json.Unmarshal(data.Contract, &route) != nil {
		return route, time.Time{}, domain.ErrUnknown
	}
	return route, data.StartedAt, nil
}

// FailApprovedDispatch distinguishes a grant with no send permit from a
// request whose provider outcome is unknown. No back-up is scheduled in Go.
func (s *Store) FailApprovedDispatch(ctx context.Context, d application.Dispatch, cause error) (domain.Record, error) {
	if d.Call.Origin != "sdk" || s.grant == uuid.Nil || d.Call.Run != s.grant || d.Call.Actor != s.actor.ID || d.Pool == nil || d.Pool.FreezeID != d.Call.ID {
		return domain.Record{}, domain.ErrForbidden
	}
	out := domain.Record{ID: d.Call.ID, State: "unknown"}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockAccountRow(tx, d.Call.Scope); err != nil {
			return err
		}
		if err := lockRequestRow(tx, d.Call.ID); err != nil {
			return err
		}
		if err := verifyCallIdentity(tx, d.Call); err != nil {
			return err
		}
		var err error
		out, err = scanRecord(tx, d.Call.ID)
		if err != nil {
			return err
		}
		if out.State != "sending" {
			return nil
		}
		var latest gatewayAttempt
		q := tx.Select("id,state").Where("request_id=?", d.Call.ID).Order("number DESC").Limit(1).Find(&latest)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return releaseHeld(tx, d.Call, &out)
		}
		if latest.State != "sending" {
			return domain.ErrUnknown
		}
		scoped := *s
		scoped.db = tx
		d.Attempt = latest.ID
		if errors.Is(cause, application.ErrNotSent) {
			out, err = scoped.ReleaseNotSent(ctx, d, cause)
			return err
		}
		out.State = "unknown"
		return scoped.Unknown(ctx, d.Call.ID, d.Attempt)
	})
	if err != nil {
		return out, err
	}
	if out.State == "released" {
		return out, domain.ErrUnavailable
	}
	return out, domain.ErrUnknown
}

func loadChatPreview(tx *gorm.DB, id uuid.UUID, approved bool) (domain.Model, error) {
	if !approved {
		m, _, err := loadPlan(tx, id, planPreview)
		return m, err
	}
	policy, err := currentGatewayPolicy(tx, id)
	if err != nil {
		return domain.Model{}, err
	}
	use := planPreview
	if policy.ModelID != uuid.Nil {
		use = planPoolPreview
	}
	m, primary, err := loadPlan(tx, id, use)
	if err != nil {
		return m, err
	}
	if policy.ModelID != uuid.Nil {
		_, err = eligibleGatewayMembers(tx, m, primary, policy)
	}
	return m, err
}
