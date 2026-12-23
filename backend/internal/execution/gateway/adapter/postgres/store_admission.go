package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// Admit commits request identity, one hold and one independently audited attempt.
func (s *Store) Admit(ctx context.Context, call domain.Call) (application.Dispatch, error) {
	var result application.Dispatch
	if call.ID == uuid.Nil || call.Actor != s.actor.ID || call.Scope == uuid.Nil || call.Key == "" || len(call.Key) > 160 || len(call.Hash) != 64 || call.Limit < 0 || call.Deadline.Before(time.Now()) || call.Model.Validate() != nil {
		return result, domain.ErrInvalid
	}
	validated, validateErr := application.Prepare(call.Model, call.Actor, call.Scope, call.Project, call.Run, call.Key, call.Origin, call.Raw)
	if validateErr != nil || validated.Hash != call.Hash || validated.TextQuote != call.TextQuote || validated.Limit != call.Limit || validated.Stream != call.Stream || validated.EstimatedVideoTokens != call.EstimatedVideoTokens {
		return result, domain.ErrInvalid
	}
	if call.Origin == agentGatewayOrigin {
		return result, domain.ErrForbidden
	}
	return s.admitPrepared(ctx, call)
}

// admitPrepared is the only writer of requests and reservations. Its callers
// either revalidated a native body or verified a pinned Agent run.
func (s *Store) admitPrepared(ctx context.Context, call domain.Call) (application.Dispatch, error) {
	var result application.Dispatch
	agent := call.Origin == agentGatewayOrigin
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
			if err := tx.Exec("INSERT INTO ai.account(scope_id) VALUES(?) ON CONFLICT DO NOTHING", call.Scope).Error; err != nil {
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
			releasedRoute, err = reviewedRoute(tx, call, planAdmission)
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
			var frozen struct{ Estimate []byte }
			q := tx.Raw(`SELECT contract->'MediaEstimate' AS estimate FROM ai.quote
				WHERE id=? AND scope_id=? AND actor_id=? AND idempotency_key=? AND input_hash=?`,
				call.ID, call.Scope, call.Actor, call.Key, call.Hash).Scan(&frozen)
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
		contract, err := json.Marshal(call.Model)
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
			r = tx.Exec("UPDATE ai.account SET available=?,held=?,version=version+1 WHERE scope_id=? AND version=?", account.Available-reservation, account.Held+reservation, call.Scope, account.Version)
			if r.Error != nil {
				return r.Error
			}
			if r.RowsAffected != 1 {
				return domain.ErrConflict
			}
		}
		if err := tx.Exec(`INSERT INTO ai.request(id,scope_id,actor_id,project_id,run_id,origin,idempotency_key,input_hash,model_id,release_id,contract,stream,deadline,state) VALUES(?,?,?,?,?,?,?,?,?,?,?::jsonb,?,?,'sending')`, call.ID, call.Scope, call.Actor, nullable(call.Project), nullable(call.Run), call.Origin, call.Key, call.Hash, call.Model.ID, modelReleaseID(call.Model), string(contract), call.Stream, call.Deadline).Error; err != nil {
			return err
		}
		if !verification {
			if err := tx.Exec("INSERT INTO ai.hold(request_id,amount,authorized) VALUES(?,?,?)", call.ID, reservation, authorized).Error; err != nil {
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
		if call.Model.Release != nil {
			attempt, route, err = insertAttempt(tx, call, releasedRoute, 1)
		} else {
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
		Document         []byte
		KeyID            string
		SupplierID       uuid.UUID
		Ciphertext       []byte
	}
	if err := tx.Exec(`SELECT q.name FROM ai.quota q WHERE q.name IN(SELECT quota_group FROM ai.route WHERE model_id=?) ORDER BY q.name FOR UPDATE`, call.Model.ID).Error; err != nil {
		return uuid.Nil, domain.Route{}, err
	}
	err := tx.Raw(`SELECT r.id,r.credential_id,r.quota_group,current_route.document,c.key_id,c.supplier_id,c.ciphertext,q.concurrency,q.requests_per_minute AS rpm FROM ai.route r
 JOIN ai.route_current current_route ON current_route.id=r.id
 JOIN ai.credential c ON c.id=r.credential_id AND c.state='active' JOIN ai.quota q ON q.name=r.quota_group
 CROSS JOIN LATERAL (
   SELECT CASE WHEN ?::uuid IS NOT NULL AND EXISTS(
     SELECT 1 FROM ai.route serving JOIN ai.model m ON m.id=serving.model_id AND m.enabled
     JOIN ai.credential k ON k.id=serving.credential_id AND k.state='active'
     WHERE serving.quota_group=q.name AND serving.enabled
   ) THEN 1 ELSE 0 END AS serving_reserve
 ) capacity
 WHERE r.model_id=? AND ((?::uuid IS NULL AND r.enabled) OR (r.id=? AND NOT r.enabled)) AND NOT EXISTS (SELECT 1 FROM ai.route failed WHERE failed.id=? AND
 (failed.quota_group=r.quota_group OR failed.document->>'supplier'=r.document->>'supplier'))
 AND (q.cooldown_until IS NULL OR (q.cooldown_until<=clock_timestamp() AND NOT EXISTS (
 SELECT 1 FROM ai.attempt p WHERE p.quota_group=q.name AND p.started_at>=GREATEST(q.cooldown_until,clock_timestamp()-interval '30 seconds')
 AND p.state IN ('ready','sending','unknown'))))
 AND (SELECT count(*) FROM ai.attempt a WHERE a.quota_group=q.name AND a.state IN ('ready','sending','pending','unknown'))<q.concurrency-capacity.serving_reserve
 AND (SELECT count(*) FROM ai.attempt a WHERE a.quota_group=q.name AND a.started_at>clock_timestamp()-interval '1 minute')<q.requests_per_minute-capacity.serving_reserve
 ORDER BY r.priority,r.id FOR SHARE OF r,c`, nullable(verification), call.Model.ID, nullable(verification), verification, excluded).Scan(&rows).Error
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
	if err := tx.Exec(`INSERT INTO ai.attempt(id,request_id,number,route_id,credential_id,quota_group,contract,release_id,state)
 VALUES(?,?,?,?,?,?,?::jsonb,?,'sending')`, id, call.ID, number, route.ID, route.Credential, route.Group, string(raw), modelReleaseID(call.Model)).Error; err != nil {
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
		r := tx.Raw("SELECT state FROM ai.request WHERE id=? AND deadline>clock_timestamp() FOR UPDATE", failed.Call.ID).Scan(&state)
		if r.Error != nil {
			return r.Error
		}
		if state != "sending" {
			return domain.ErrUnknown
		}
		r = tx.Exec("UPDATE ai.attempt SET state='not_sent',transport_failed=true WHERE id=? AND request_id=? AND number=1 AND state='sending' AND receipt IS NULL", failed.Attempt, failed.Call.ID)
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
		if err := tx.Exec("SELECT scope_id FROM ai.account WHERE scope_id=? FOR UPDATE", d.Call.Scope).Error; err != nil {
			return err
		}
		if err := tx.Exec("SELECT id FROM ai.request WHERE id=? FOR UPDATE", d.Call.ID).Error; err != nil {
			return err
		}
		transportFailure := errors.Is(cause, application.ErrNotSent)
		r := tx.Exec("UPDATE ai.attempt SET state='not_sent',transport_failed=? WHERE id=? AND request_id=? AND (state='sending' OR (? AND state='unknown')) AND receipt IS NULL", transportFailure, d.Attempt, d.Call.ID, d.Call.Origin == agentGatewayOrigin)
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
		if err := tx.Raw("SELECT count(*) FROM ai.attempt WHERE request_id=? AND state<>'not_sent'", d.Call.ID).Scan(&pending).Error; err != nil {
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
	if err := tx.Raw("SELECT q.name FROM ai.attempt a JOIN ai.quota q ON q.name=a.quota_group WHERE a.id=? AND a.state='not_sent' FOR UPDATE OF q", attempt).Row().Scan(&group); err != nil {
		return err
	}
	return tx.Exec(`UPDATE ai.quota q SET cooldown_until=clock_timestamp()+interval '30 seconds' FROM ai.attempt a
 WHERE a.id=? AND q.name=? AND (a.started_at>=q.cooldown_until OR (q.cooldown_until IS NULL AND
 (SELECT count(*)=3 AND bool_and(recent.transport_failed) FROM (
   SELECT transport_failed FROM ai.attempt WHERE quota_group=q.name AND started_at>clock_timestamp()-interval '1 minute'
   ORDER BY started_at DESC,id LIMIT 3) recent)))`, attempt, group).Error
}

// A receipt from a new admission after the cooldown proves this quota is reachable again.
func restoreProbedQuota(tx *gorm.DB, attempt uuid.UUID) error {
	return tx.Exec(`UPDATE ai.quota q SET cooldown_until=NULL FROM ai.attempt a
 WHERE a.id=? AND q.name=a.quota_group AND a.started_at>=q.cooldown_until`, attempt).Error
}
