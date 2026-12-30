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
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// Admit commits request identity, one hold and one independently audited attempt.
func (s *Store) Admit(ctx context.Context, call domain.Call) (application.Dispatch, error) {
	var result application.Dispatch
	if call.ID == uuid.Nil || call.Actor != s.actor.ID || call.Scope == uuid.Nil || call.Key == "" || len(call.Key) > 160 || len(call.Hash) != 64 || call.Limit < 0 || call.Deadline.Before(time.Now()) || call.Model.Validate() != nil {
		return result, domain.ErrInvalid
	}
	validated, validateErr := application.Prepare(call.Model, call.Actor, call.Scope, call.Project, call.Run, call.Key, call.Origin, call.Raw)
	validated.BindRoutingGroup(call.RoutingGroup)
	if validateErr != nil || validated.Hash != call.Hash || validated.TextQuote != call.TextQuote || validated.Limit != call.Limit || validated.Stream != call.Stream || validated.EstimatedVideoTokens != call.EstimatedVideoTokens {
		return result, domain.ErrInvalid
	}
	if call.Origin == agentGatewayOrigin {
		return result, domain.ErrForbidden
	}
	if call.Origin == "sdk" && s.approvedSDK && call.Model.Release != nil && call.Model.Protocol == "chat" {
		return s.reserveSDK(ctx, call)
	}
	return s.admitPrepared(ctx, call)
}

// admitPrepared is the only writer of requests and reservations. Its callers
// either revalidated a native body or verified a pinned Agent run.
func (s *Store) admitPrepared(ctx context.Context, call domain.Call) (application.Dispatch, error) {
	return s.reserveDispatch(ctx, call, false)
}

func (s *Store) reserveDispatch(ctx context.Context, call domain.Call, deferredAttempt bool) (application.Dispatch, error) {
	var result application.Dispatch
	agent := call.Origin == agentGatewayOrigin
	sdk := s.approvedSDK && call.Origin == "sdk" && s.grant != uuid.Nil
	if deferredAttempt && ((!agent && !sdk) || call.Model.Release == nil || call.Model.Protocol != "chat") {
		return result, domain.ErrInvalid
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, call.Scope, call.Project, false); err != nil {
			return err
		}
		if !agent {
			if _, err := s.checkGrant(tx, call); err != nil {
				return err
			}
		}
		if call.Model.Release != nil {
			if err := lockQuoteKey(tx, call); err != nil {
				return err
			}
		}
		verification := call.Origin == application.OnboardingOrigin || s.onboarding != uuid.Nil
		var account walletBalance
		if verification {
			if err := s.checkOnboardingCall(ctx, tx, call); err != nil {
				return err
			}
		} else {
			if err := ensureAccount(tx, call.Scope); err != nil {
				return err
			}
			if err := lockWallet(tx, call.Scope, &account); err != nil {
				return err
			}
		}
		var prior requestLookupRow
		r := tx.Model(&prior).
			Select("id", "input_hash").
			Where(map[string]any{"scope_id": call.Scope, "idempotency_key": call.Key}).
			Scan(&prior)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 1 {
			if agent || prior.InputHash != call.Hash {
				return domain.ErrConflict
			}
			record, err := scanRecord(tx, prior.ID)
			result = application.Dispatch{Call: call, Record: record}
			result.Call.ID = prior.ID
			return err
		}
		var releasedRoute domain.Route
		if call.Model.Release != nil {
			if verification {
				return domain.ErrForbidden
			}
			var err error
			use := planAdmission
			if deferredAttempt {
				// Lock before reading the service settings, in the same order as
				// the editor. Only the later attempt approval reads a key.
				var guard struct{ ID uuid.UUID }
				q := tx.Table("ai.logical_model").Select("id").Where("current_release_id=?", call.Model.Release.ID).Clauses(clause.Locking{Strength: "SHARE"}).Scan(&guard)
				if q.Error != nil {
					return q.Error
				}
				if q.RowsAffected != 1 {
					return domain.ErrConflict
				}
				p, err := currentGatewayPolicy(tx, call.Model.Release.ID)
				if err != nil {
					return err
				}
				use = planPublish
				if p.ModelID != uuid.Nil {
					use = planPoolReserve
				}
			}
			releasedRoute, err = reviewedRoute(tx, call, use)
			if err != nil {
				return err
			}
			approvedAgent := call.Origin == "agent" && s.runLimit != nil && call.Run != uuid.Nil && call.Model.Protocol == "chat"
			if !agent && !approvedAgent {
				if err := checkReleaseConfirmation(tx, call); err != nil {
					return err
				}
			}
		} else if err := checkCallSale(tx, call, verification, !agent); err != nil {
			return err
		}
		if call.Model.Protocol == "media" {
			var frozen struct{ Estimate platformdb.JSONB }
			q := tx.Table("ai.quote").
				Select("contract->'MediaEstimate' AS estimate").
				Where("id = ? AND scope_id = ? AND actor_id = ? AND idempotency_key = ? AND input_hash = ?",
					call.ID, call.Scope, call.Actor, call.Key, call.Hash).
				Scan(&frozen)
			if q.Error != nil {
				return q.Error
			}
			call.MediaEstimate = nil
			if len(frozen.Estimate) != 0 && json.Unmarshal(frozen.Estimate, &call.MediaEstimate) != nil {
				return domain.ErrInvalid
			}
		}
		reservation, err := call.ReservationCredits()
		if err != nil {
			return err
		}
		if !verification {
			if err := checkMemberSpend(tx, call.Scope, call.Actor, reservation); err != nil {
				return err
			}
		}
		authorized, err := call.AuthorizedCredits()
		if err != nil {
			return err
		}
		if !verification && account.Available < reservation {
			return domain.ErrFunds
		}
		contract, err := json.Marshal(struct {
			domain.Model
			RoutingGroup string `json:"routing_group,omitempty"`
		}{call.Model, call.RoutingGroup})
		if err != nil {
			return err
		}
		if !verification {
			budgetCall := call // Preserve the root ID on the durable request.
			if err := s.syncRunLimit(ctx, tx, &budgetCall); err != nil {
				return err
			}
			if _, err := budgetChange(tx, budgetCall, reservation, 0); err != nil {
				return err
			}
			r = tx.Table("ai.account").
				Where("scope_id = ? AND version = ?", call.Scope, account.Version).
				Updates(map[string]any{
					"available": account.Available - reservation,
					"held":      account.Held + reservation,
					"version":   gorm.Expr("version + 1"),
				})
			if r.Error != nil {
				return r.Error
			}
			if r.RowsAffected != 1 {
				return domain.ErrConflict
			}
		}
		if err := tx.Table("ai.request").Create(map[string]any{
			"id":              call.ID,
			"scope_id":        call.Scope,
			"actor_id":        call.Actor,
			"project_id":      nullable(call.Project),
			"run_id":          nullable(call.Run),
			"origin":          call.Origin,
			"idempotency_key": call.Key,
			"input_hash":      call.Hash,
			"model_id":        call.Model.ID,
			"release_id":      modelReleaseID(call.Model),
			"contract":        platformdb.JSONB(contract),
			"stream":          call.Stream,
			"deadline":        call.Deadline,
			"state":           "sending",
		}).Error; err != nil {
			return err
		}
		if !verification {
			if err := tx.Table("ai.hold").Create(map[string]any{
				"request_id": call.ID,
				"amount":     reservation,
				"authorized": authorized,
			}).Error; err != nil {
				return err
			}
			if err := money(tx, call, "freeze", -reservation, reservation, 0); err != nil {
				return err
			}
		}
		if verification && s.prepareOnboarding != nil {
			if err := s.prepareOnboarding(ctx, tx, call); err != nil {
				return err
			}
		}
		var attempt uuid.UUID
		var route domain.Route
		if call.Model.Release != nil || agent {
			if err := saveQuoteSnapshot(tx, call, s.actor.OrgID); err != nil {
				return err
			}
		}
		switch {
		case deferredAttempt:
			route = releasedRoute
		case call.Model.Release != nil:
			attempt, route, err = insertAttempt(tx, call, releasedRoute, 1)
		default:
			attempt, route, err = s.bindAttempt(tx, call, uuid.Nil, s.onboarding, 1)
		}
		if err != nil {
			return err
		}
		held := reservation
		if verification {
			bound, err := application.PurchaseBound(call.Model, route.Purchase)
			if err != nil {
				return err
			}
			if err := reserveValidation(tx, call.Run, call.ID, bound); err != nil {
				return err
			}
			held, authorized = 0, 0
		}
		result = application.Dispatch{
			OrgID:   s.actor.OrgID,
			Call:    call,
			Attempt: attempt,
			Route:   route,
			Send:    true,
			Record:  domain.Record{ID: call.ID, Scope: call.Scope, ModelID: call.Model.ID, State: "sending", Held: held, Authorized: authorized},
		}
		// Commit the recovery window with admission, including synchronous SDK/Agent calls.
		return taskruntime.Enqueue(ctx, tx, "ai.recover", call.ID.String(), call.Deadline.Add(15*time.Second))
	})
	return result, err
}

func (s *Store) bindAttempt(tx *gorm.DB, call domain.Call, excluded, verification uuid.UUID, number int) (uuid.UUID, domain.Route, error) {
	var rows []struct {
		Concurrency, RPM int32
		ID, CredentialID uuid.UUID
		QuotaGroup       string
		Document         platformdb.JSONB
		KeyID            string
		SupplierID       uuid.UUID
		Ciphertext       []byte
	}
	var lockedQuotas []struct{ Name string }
	quotaNames := tx.Table("ai.route").Select("quota_group").Where("model_id = ?", call.Model.ID)
	if err := tx.Table("ai.quota AS q").
		Select("q.name").
		Where("q.name IN (?)", quotaNames).
		Order("q.name").
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&lockedQuotas).Error; err != nil {
		return uuid.Nil, domain.Route{}, err
	}
	err := tx.Table("ai.route AS r").
		Select("r.id, r.credential_id, r.quota_group, current_route.document, c.key_id, c.supplier_id, c.ciphertext, q.concurrency, q.requests_per_minute AS rpm").
		Joins("JOIN ai.route_current current_route ON current_route.id = r.id").
		Joins("JOIN ai.credential c ON c.id = r.credential_id AND c.state = 'active'").
		Joins("JOIN ai.quota q ON q.name = r.quota_group").
		Joins(`CROSS JOIN LATERAL (
			SELECT CASE WHEN ?::uuid IS NOT NULL AND EXISTS(
				SELECT 1 FROM ai.route serving JOIN ai.model m ON m.id = serving.model_id AND m.enabled
				JOIN ai.credential k ON k.id = serving.credential_id AND k.state = 'active'
				WHERE serving.quota_group = q.name AND serving.enabled
			) THEN 1 ELSE 0 END AS serving_reserve
		) capacity`, nullable(verification)).
		Where("r.model_id = ? AND ((?::uuid IS NULL AND r.enabled) OR (r.id = ? AND NOT r.enabled))", call.Model.ID, nullable(verification), verification).
		Where("NOT EXISTS (SELECT 1 FROM ai.route failed WHERE failed.id = ? AND (failed.quota_group = r.quota_group OR failed.document->>'supplier' = r.document->>'supplier'))", excluded).
		Where(`(q.cooldown_until IS NULL OR (q.cooldown_until <= clock_timestamp() AND NOT EXISTS (
			SELECT 1 FROM ai.attempt p WHERE p.quota_group = q.name AND p.started_at >= GREATEST(q.cooldown_until, clock_timestamp() - interval '30 seconds')
			AND p.state IN ('ready','sending','unknown'))))`).
		Where("(SELECT count(*) FROM ai.attempt a WHERE a.quota_group = q.name AND a.state IN ('ready','sending','pending','unknown')) < q.concurrency - capacity.serving_reserve").
		Where("(SELECT count(*) FROM ai.attempt a WHERE a.quota_group = q.name AND a.started_at > clock_timestamp() - interval '1 minute') < q.requests_per_minute - capacity.serving_reserve").
		Order("r.priority, r.id").
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "r, c", Raw: true}}).
		Scan(&rows).Error
	if err != nil {
		return uuid.Nil, domain.Route{}, err
	}
	routes := make([]domain.Route, 0, len(rows))
	for _, row := range rows {
		var route domain.Route
		if json.Unmarshal(row.Document, &route) != nil || route.ID != row.ID || route.ModelID != call.Model.ID || route.Credential != row.CredentialID || route.Supplier != row.SupplierID || route.Group != row.QuotaGroup || route.Protocol != call.Model.Protocol || route.Purchase.Validate() != nil {
			continue
		}
		// Reject a route before freezing dispatch if its published worst case exceeds procurement policy.
		cost, err := application.PurchaseBound(call.Model, route.Purchase)
		if err != nil || cost > call.Model.PurchaseCap {
			continue
		}
		route.MaxConcurrency, route.RPMLimit = row.Concurrency, row.RPM
		route.KeyID = row.KeyID
		route.Ciphertext = row.Ciphertext
		routes = append(routes, route)
	}
	if len(routes) == 0 {
		return uuid.Nil, domain.Route{}, domain.ErrUnavailable
	}
	// Never execute external network RPCs while holding FOR UPDATE quota/wallet locks.
	// Deterministic priority ordering from SQL already selects the highest-priority healthy route.
	return insertAttempt(tx, call, routes[0], number)
}

func insertAttempt(tx *gorm.DB, call domain.Call, route domain.Route, number int) (uuid.UUID, domain.Route, error) {
	raw, err := json.Marshal(route)
	if err != nil {
		return uuid.Nil, domain.Route{}, err
	}
	id := uuid.New()
	if err := tx.Table("ai.attempt").Create(map[string]any{
		"id":            id,
		"request_id":    call.ID,
		"number":        number,
		"route_id":      route.ID,
		"credential_id": route.Credential,
		"quota_group":   route.Group,
		"contract":      platformdb.JSONB(raw),
		"release_id":    modelReleaseID(call.Model),
		"state":         "sending",
	}).Error; err != nil {
		return uuid.Nil, domain.Route{}, err
	}
	return id, route, nil
}

// Backup is reachable only after affirmative not-sent evidence from our provider.
func (s *Store) Backup(ctx context.Context, failed application.Dispatch) (application.Dispatch, error) {
	next := failed
	next.Send = false
	if failed.Call.Model.Release != nil || failed.Call.Origin == application.OnboardingOrigin {
		return next, domain.ErrUnavailable
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := verifyCallIdentity(tx, failed.Call); err != nil {
			return err
		}
		var state string
		r := tx.Table("ai.request").
			Select("state").
			Where("id = ? AND deadline > clock_timestamp()", failed.Call.ID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&state)
		if r.Error != nil {
			return r.Error
		}
		if state != "sending" {
			return domain.ErrUnknown
		}
		r = tx.Table("ai.attempt").
			Where("id = ? AND request_id = ? AND number = 1 AND state = ? AND receipt IS NULL", failed.Attempt, failed.Call.ID, "sending").
			Updates(map[string]any{
				"state":            "not_sent",
				"transport_failed": true,
			})
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrUnknown
		}
		if err := s.check(ctx, tx, failed.Call.Scope, failed.Call.Project, false); err != nil {
			return err
		}
		id, route, err := s.bindAttempt(tx, failed.Call, failed.Route.ID, uuid.Nil, 2)
		if err != nil {
			return err
		}
		if err := coolDownUnsentQuota(tx, failed.Attempt); err != nil {
			return err
		}
		next.Attempt = id
		next.Route = route
		next.Send = true
		return nil
	})
	return next, err
}

// ReleaseNotSent is used only when our transport proves no request was sent.
func (s *Store) ReleaseNotSent(ctx context.Context, d application.Dispatch, cause error) (domain.Record, error) {
	var out domain.Record
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := verifyCallIdentity(tx, d.Call); err != nil {
			return err
		}
		if err := lockAccountRow(tx, d.Call.Scope); err != nil {
			return err
		}
		if err := lockRequestRow(tx, d.Call.ID); err != nil {
			return err
		}
		transportFailure := errors.Is(cause, application.ErrNotSent)
		r := tx.Table("ai.attempt").
			Where("id = ? AND request_id = ? AND (state = ? OR (? AND state = ?)) AND receipt IS NULL",
				d.Attempt, d.Call.ID, "sending", d.Call.Origin == agentGatewayOrigin, "unknown").
			Updates(map[string]any{
				"state":            "not_sent",
				"transport_failed": transportFailure,
			})
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrUnknown
		}
		if transportFailure && d.Call.Model.Release == nil {
			if err := coolDownUnsentQuota(tx, d.Attempt); err != nil {
				return err
			}
		}
		var pending int64
		if err := tx.Table("ai.attempt").
			Where("request_id = ? AND state <> ?", d.Call.ID, "not_sent").
			Count(&pending).Error; err != nil {
			return err
		}
		if pending > 0 {
			return domain.ErrUnknown
		}
		var err error
		out, err = scanRecord(tx, d.Call.ID)
		if err != nil {
			return err
		}
		if err := releaseHeld(tx, d.Call, &out); err != nil {
			return err
		}
		if out.ReleaseID != uuid.Nil && transportFailure && d.Call.Origin != agentGatewayOrigin {
			return taskruntime.Enqueue(ctx, tx, SettlementKind, d.Call.ID.String(), time.Now())
		}
		return nil
	})
	return out, err
}

// Only proven pre-send failures contribute to the circuit. Older admissions cannot extend a newer cooldown.
func coolDownUnsentQuota(tx *gorm.DB, attempt uuid.UUID) error {
	var group string
	if err := tx.Table("ai.attempt AS a").
		Select("q.name").
		Joins("JOIN ai.quota q ON q.name = a.quota_group").
		Where("a.id = ? AND a.state = ?", attempt, "not_sent").
		Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "q", Raw: true}}).
		Row().Scan(&group); err != nil {
		return err
	}
	return tx.Table("ai.quota").
		Where("name = ?", group).
		Where(`EXISTS (SELECT 1 FROM ai.attempt a WHERE a.id = ? AND (a.started_at >= ai.quota.cooldown_until OR (ai.quota.cooldown_until IS NULL AND
			(SELECT count(*) = 3 AND bool_and(recent.transport_failed) FROM (
				SELECT transport_failed FROM ai.attempt WHERE quota_group = ai.quota.name AND started_at > clock_timestamp() - interval '1 minute'
				ORDER BY started_at DESC, id LIMIT 3) recent))))`, attempt).
		Update("cooldown_until", gorm.Expr("clock_timestamp() + interval '30 seconds'")).Error
}

// A receipt from a new admission after the cooldown proves this quota is reachable again.
func restoreProbedQuota(tx *gorm.DB, attempt uuid.UUID) error {
	return tx.Table("ai.quota").
		Where("EXISTS (SELECT 1 FROM ai.attempt a WHERE a.id = ? AND ai.quota.name = a.quota_group AND a.started_at >= ai.quota.cooldown_until)", attempt).
		Update("cooldown_until", nil).Error
}
