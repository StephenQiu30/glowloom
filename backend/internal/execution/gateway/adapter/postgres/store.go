// Package postgres persists the rebuilt AI facts and one funds lifecycle.
package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// Authority retains live Identity/Creation locks in the same transaction.
type Authority func(context.Context, *gorm.DB, identity.Principal, uuid.UUID, uuid.UUID, bool) error

// HeatmapInvalidator evicts cached credit activity projections after balance or spend mutations.
type HeatmapInvalidator interface {
	InvalidateScope(context.Context, uuid.UUID) error
}

// Store never delegates model consumption to legacy operation or billing tables.
type Store struct {
	planner            channelPlanner
	onboarding         uuid.UUID
	prepareOnboarding  onboardingAdmission
	workerPermit       WorkerPermit
	runLimit           RunLimit
	grant              uuid.UUID
	db                 *gorm.DB
	actor              identity.Principal
	authorize          Authority
	heatmapInvalidator HeatmapInvalidator
}

// New binds each business transaction to the initiating actor and authority.
func New(db *gorm.DB, actor identity.Principal, authorize Authority) *Store {
	return &Store{db: db, actor: actor, authorize: authorize}
}

type channelPlanner interface {
	SelectChannel(context.Context, []domain.Route) (uuid.UUID, error)
}

// WithPlanner attaches the runtime's scheduler for both initial and replacement attempts.
func (s *Store) WithPlanner(provider application.Provider) *Store {
	s.planner, _ = provider.(channelPlanner)
	return s
}

// WithHeatmapInvalidator attaches an optional cache invalidator triggered after ledger settles.
func (s *Store) WithHeatmapInvalidator(inv HeatmapInvalidator) *Store {
	if s != nil {
		s.heatmapInvalidator = inv
	}
	return s
}
func (s *Store) check(ctx context.Context, tx *gorm.DB, scope, project uuid.UUID, admin bool) error {
	if s.authorize == nil || s.actor.ID == uuid.Nil {
		return domain.ErrForbidden
	}
	return s.authorize(ctx, tx, s.actor, scope, project, admin)
}

type currentModelRow struct {
	Document []byte
	Enabled  bool
	Draft    bool
}

func (currentModelRow) TableName() string { return "ai.model_current" }

// Model resolves the current published version for an exact name and protocol.
func (s *Store) Model(ctx context.Context, name, protocol string) (domain.Model, error) {
	var row currentModelRow
	r := s.db.WithContext(ctx).Model(&row).
		Select("document").
		Where(map[string]any{"name": name, "enabled": true}).
		Where("document->>'protocol' = ?", protocol).
		Scan(&row)
	if r.Error != nil {
		return domain.Model{}, r.Error
	}
	var m domain.Model
	if r.RowsAffected != 1 || json.Unmarshal(row.Document, &m) != nil || m.Validate() != nil || m.Protocol != protocol {
		return m, domain.ErrUnavailable
	}
	return m, nil
}
func scanRecord(tx *gorm.DB, id uuid.UUID) (domain.Record, error) {
	var row struct {
		Origin, Protocol                                           string
		ID, Scope, ModelID, ReleaseID                              uuid.UUID
		Corrected                                                  bool
		State                                                      string
		Held, Charged, Released, Authorized, ExtraCharged, Overage int64
		SaleMicros                                                 *int64
		Receipt, Reconciliation, OutputDurationEvidence            []byte
		Created                                                    time.Time
	}
	r := tx.Raw(`SELECT r.id,r.origin,r.contract->>'protocol' AS protocol,r.scope_id AS scope,r.model_id,r.release_id,r.state,COALESCE(h.amount,0) AS held,
        EXISTS(SELECT 1 FROM ai.money_event WHERE request_id=r.id AND kind='correction') AS corrected,
		COALESCE(h.charged,0) AS charged,COALESCE(h.authorized,h.amount,0) AS authorized,
        COALESCE(h.extra_charged,0) AS extra_charged,COALESCE(h.overage,0) AS overage,h.sale_micros,
		COALESCE(h.released,0) AS released,r.created_at AS created,
 a.receipt, a.output_duration_evidence, evidence.evidence AS reconciliation
 FROM ai.request r LEFT JOIN ai.hold h ON h.request_id=r.id
 LEFT JOIN LATERAL (SELECT id,receipt,output_duration_evidence FROM ai.attempt WHERE request_id=r.id AND receipt IS NOT NULL ORDER BY number DESC LIMIT 1) a ON true
 LEFT JOIN ai.reconciliation evidence ON evidence.attempt_id=a.id AND evidence.request_id=r.id
 WHERE r.id=?`, id).Scan(&row)
	if r.Error != nil {
		return domain.Record{}, r.Error
	}
	if r.RowsAffected != 1 {
		return domain.Record{}, domain.ErrUnavailable
	}
	result := domain.Record{ID: row.ID, Origin: row.Origin, Protocol: row.Protocol, ReleaseID: row.ReleaseID, Corrected: row.Corrected, Scope: row.Scope, ModelID: row.ModelID, State: row.State, Held: row.Held, Authorized: row.Authorized, ExtraCharged: row.ExtraCharged, Overage: row.Overage, SaleMicros: row.SaleMicros, Charged: row.Charged, Released: row.Released, Created: row.Created}
	if len(row.Receipt) > 0 {
		var receipt domain.Receipt
		if json.Unmarshal(row.Receipt, &receipt) != nil {
			return result, domain.ErrInvalid
		}
		if receipt.PurchasePending && len(row.OutputDurationEvidence) > 0 {
			if err := applyOutputDuration(&receipt, row.OutputDurationEvidence); err != nil {
				return result, err
			}
		}
		if (receipt.PurchasePending || receipt.PurchaseEstimated) && len(row.Reconciliation) > 0 {
			var evidence videoUsageEvidence
			if json.Unmarshal(row.Reconciliation, &evidence) != nil {
				return result, domain.ErrInvalid
			}
			switch {
			case receipt.PurchasePending && evidence.NotCharged:
				receipt.PurchasePending = false
				receipt.PurchaseMicros = 0
			case receipt.PurchaseEstimated && evidence.ReportedInvoice:
				if evidence.PurchaseMicros == nil || *evidence.PurchaseMicros < 0 {
					return result, domain.ErrInvalid
				}
				receipt.PurchaseMicros = *evidence.PurchaseMicros
				receipt.PurchaseEstimated = false
			case receipt.PurchasePending && evidence.PurchaseMicros != nil:
				if evidence.Usage == nil || evidence.Usage.Validate() != nil || *evidence.PurchaseMicros < 0 {
					return result, domain.ErrInvalid
				}
				receipt.Usage = *evidence.Usage
				receipt.PurchaseMicros = *evidence.PurchaseMicros
				receipt.PurchasePending = false
			}
		}
		result.Receipt = &receipt
	}
	return result, nil
}

type requestLookupRow struct {
	ID        uuid.UUID
	ActorID   uuid.UUID
	Origin    string
	InputHash string
	State     string
}

func (requestLookupRow) TableName() string { return "ai.request" }

// Read repeats live scope authorization; possession of a UUID gives no access.
func (s *Store) Read(ctx context.Context, scope, id uuid.UUID) (domain.Record, error) {
	var record domain.Record
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, scope, uuid.Nil, false); err != nil {
			return err
		}
		var owner requestLookupRow
		if err := tx.Model(&owner).
			Select("actor_id", "origin").
			Where(map[string]any{"id": id, "scope_id": scope}).
			Scan(&owner).Error; err != nil {
			return err
		}
		if owner.Origin == application.OnboardingOrigin {
			if err := s.check(ctx, tx, scope, uuid.Nil, true); err != nil {
				return err
			}
		}
		if owner.ActorID != s.actor.ID {
			allowed, err := CanReadLedger(tx, scope, s.actor.ID)
			if err != nil {
				return err
			}
			if !allowed {
				return domain.ErrForbidden
			}
		}
		var err error
		record, err = scanRecord(tx, id)
		// Never expose the contents of previously billed private embedding receipts.
		if (owner.ActorID != s.actor.ID || owner.Origin == "project_rag") && record.Receipt != nil {
			record.Receipt.Body = json.RawMessage("null")
		}
		if err == nil && record.Scope != scope {
			return domain.ErrForbidden
		}
		return err
	})
	return record, err
}

// Grant is an explicit audited administrator event, never implicit account funding.
func (s *Store) Grant(ctx context.Context, scope uuid.UUID, key string, credits int64) error {
	if scope == uuid.Nil || key == "" || len(key) > 120 || credits < 1 || credits > domain.MaxCreditGrant {
		return domain.ErrInvalid
	}
	hash := domain.Digest([]byte(fmt.Sprintf("%s/%d", scope, credits)))
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, scope, uuid.Nil, true); err != nil {
			return err
		}
		_, err := s.grantCredits(tx, scope, key, "grant/"+key, hash, credits)
		return err
	})
}

func (s *Store) grantCredits(tx *gorm.DB, scope uuid.UUID, reference, eventKey, hash string, credits int64) (uuid.UUID, error) {
	if err := tx.Exec("INSERT INTO ai.account(scope_id) VALUES(?) ON CONFLICT DO NOTHING", scope).Error; err != nil {
		return uuid.Nil, err
	}
	var account walletBalance
	if err := lockWallet(tx, scope, &account); err != nil {
		return uuid.Nil, err
	}
	var prior struct {
		ID         uuid.UUID
		SourceHash string
	}
	r := tx.Raw("SELECT id,source_hash FROM ai.money_event WHERE scope_id=? AND event_key=?", scope, eventKey).Scan(&prior)
	if r.Error != nil {
		return uuid.Nil, r.Error
	}
	if r.RowsAffected > 0 {
		if prior.SourceHash != hash {
			return uuid.Nil, domain.ErrConflict
		}
		return prior.ID, nil
	}
	if account.Available > billingdomain.MaxWholeCredits-account.Held-credits {
		return uuid.Nil, domain.ErrConflict
	}
	eventID := uuid.New()
	if err := tx.Exec(`INSERT INTO ai.money_event(id,scope_id,actor_id,source_reference,event_key,kind,available_delta,held_delta,spent_delta,source_hash)
		VALUES(?,?,?,?,?,'grant',?,0,0,?)`, eventID, scope, s.actor.ID, reference, eventKey, credits, hash).Error; err != nil {
		return uuid.Nil, err
	}
	r = tx.Exec("UPDATE ai.account SET available=?,version=version+1 WHERE scope_id=? AND version=?", account.Available+credits, scope, account.Version)
	if r.Error != nil {
		return uuid.Nil, r.Error
	}
	if r.RowsAffected != 1 {
		return uuid.Nil, domain.ErrConflict
	}
	return eventID, nil
}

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
		result = application.Dispatch{OrgID: s.actor.OrgID, Call: call, Attempt: attempt, Route: route, Send: true, Record: domain.Record{ID: call.ID, Scope: call.Scope, ModelID: call.Model.ID, State: "sending", Held: held, Authorized: authorized}}
		// Commit the recovery window with admission, including synchronous SDK/Agent calls.
		return taskruntime.Enqueue(ctx, tx, "ai.recover", call.ID.String(), call.Deadline.Add(15*time.Second))
	})
	return result, err
}
func mustJSON(v any) []byte { b, _ := json.Marshal(v); return b }
func nullable(id uuid.UUID) any {
	if id == uuid.Nil {
		return nil
	}
	return id
}
func money(tx *gorm.DB, call domain.Call, kind string, available, held, spent int64) error {
	return moneyEntry(tx, call, kind+"/"+call.ID.String(), kind, available, held, spent)
}
func moneyEntry(tx *gorm.DB, call domain.Call, key, kind string, available, held, spent int64) error {
	return tx.Exec(`INSERT INTO ai.money_event(id,scope_id,actor_id,request_id,event_key,kind,available_delta,held_delta,spent_delta,source_hash) VALUES(?,?,?,?,?,?,?,?,?,?)`, uuid.New(), call.Scope, call.Actor, call.ID, key, kind, available, held, spent, call.Hash).Error
}

type budgetUse struct{ Project, Run bool }

func budgetChange(tx *gorm.DB, call domain.Call, hold, spent int64) (budgetUse, error) {
	var applied budgetUse
	ids := []uuid.UUID{}
	if call.Project != uuid.Nil {
		ids = append(ids, call.Project)
	}
	if call.Run != uuid.Nil && call.Run != call.Project {
		ids = append(ids, call.Run)
	}
	if len(ids) == 0 {
		return applied, nil
	}
	var rows []struct {
		ID                        uuid.UUID
		LimitCredits, Held, Spent int64
	}
	if err := tx.Raw("SELECT id,limit_credits,held,spent FROM ai.budget WHERE scope_id=? AND id IN ? ORDER BY id FOR UPDATE", call.Scope, ids).Scan(&rows).Error; err != nil {
		return budgetUse{}, err
	}
	// Only new holds require a run budget. Wallet-backed settlements retain
	// their run identity but have no run budget row.
	if hold > 0 && call.Run != uuid.Nil {
		found := false
		for _, row := range rows {
			if row.ID == call.Run {
				found = true
			}
		}
		if !found {
			return budgetUse{}, domain.ErrBudget
		}
	}
	for _, row := range rows {
		switch row.ID {
		case call.Project:
			applied.Project = true
		case call.Run:
			applied.Run = true
		}
		if row.Held+hold < 0 || row.Spent+spent < 0 || row.Held+hold+row.Spent+spent > row.LimitCredits {
			return budgetUse{}, domain.ErrBudget
		}
		if err := tx.Exec("UPDATE ai.budget SET held=?,spent=? WHERE scope_id=? AND id=?", row.Held+hold, row.Spent+spent, call.Scope, row.ID).Error; err != nil {
			return budgetUse{}, err
		}
	}
	return applied, nil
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

// Unknown never frees credits or reopens a send, including client cancellation.
func (s *Store) Unknown(ctx context.Context, request, attempt uuid.UUID) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("UPDATE ai.request SET state='unknown',updated_at=clock_timestamp() WHERE id=? AND state IN ('sending','pending')", request).Error; err != nil {
			return err
		}
		return tx.Exec("UPDATE ai.attempt SET state='unknown' WHERE id=? AND request_id=? AND state IN ('sending','pending')", attempt, request).Error
	})
}

// SaveReceipt is separate from settlement: a money failure must not lose provider evidence.
func (s *Store) SaveReceipt(ctx context.Context, request, attempt uuid.UUID, receipt domain.Receipt) error {
	if receipt.Usage.Validate() != nil || receipt.PurchaseMicros < 0 {
		return domain.ErrInvalid
	}
	raw, err := json.Marshal(receipt)
	if err != nil || len(raw) > 32<<20 {
		return domain.ErrInvalid
	}
	hash := domain.Digest(raw)
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var modelData []byte
		if err := tx.Raw("SELECT contract FROM ai.request WHERE id=? FOR UPDATE", request).Row().Scan(&modelData); err != nil {
			return err
		}
		var model domain.Model
		if json.Unmarshal(modelData, &model) != nil {
			return domain.ErrInvalid
		}
		var row struct {
			Receipt  []byte
			Digest   string
			State    string
			Contract []byte
		}
		r := tx.Raw("SELECT receipt,digest,state,contract FROM ai.attempt WHERE id=? AND request_id=? FOR UPDATE", attempt, request).Scan(&row)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrConflict
		}
		if len(row.Receipt) > 0 {
			if row.Digest != hash {
				return domain.ErrConflict
			}
			return nil
		}
		if row.State != "sending" && row.State != "pending" && row.State != "unknown" {
			return domain.ErrConflict
		}
		var route domain.Route
		if json.Unmarshal(row.Contract, &route) != nil {
			return domain.ErrInvalid
		}
		if model.Release != nil {
			if err := usageEvidence(tx, request, attempt, model, receipt, hash); err != nil {
				return err
			}
		} else if err := restoreProbedQuota(tx, attempt); err != nil {
			return err
		}
		if model.UsesVideoDeliveryMeter() {
			return saveVideoReceipt(ctx, tx, request, attempt, row.State, route, model.UsesOutputVideoDuration(), receipt, raw, hash)
		}
		if receipt.PurchasePending {
			if tariff := model.Price.MediaTariff; tariff == nil || !tariff.UsesAuthorizedCeiling() && tariff.ArkAudio == nil && tariff.Image == nil ||
				receipt.Usage != (domain.Usage{}) || receipt.PurchaseMicros != 0 || receipt.DeliveryFailed {
				return domain.ErrInvalid
			}
			var result operation.GenerationResult
			if json.Unmarshal(receipt.Body, &result) != nil || result.Outcome != operation.ProviderOutcomeCompleted ||
				result.State != operation.ProviderTaskSucceeded ||
				len(result.MediaArtifacts(strings.TrimSuffix(model.Capability, ".generate"))) == 0 {
				return domain.ErrInvalid
			}
			if err := tx.Exec("UPDATE ai.attempt SET receipt=?::jsonb,digest=?,state='received',received_at=clock_timestamp() WHERE id=?", string(raw), hash, attempt).Error; err != nil {
				return err
			}
			if err := tx.Exec("UPDATE ai.request SET state='unknown',updated_at=clock_timestamp() WHERE id=?", request).Error; err != nil {
				return err
			}
			if tariff := route.Purchase.MediaTariff; tariff != nil && tariff.Meter == domain.ReportedImageAmount && receipt.UpstreamID != "" {
				return taskruntime.Enqueue(ctx, tx, ImageUsageKind, request.String(), time.Now())
			}
			return nil
		}
		cost, err := route.Purchase.Cost(receipt.Usage)
		if err != nil || cost != receipt.PurchaseMicros {
			return domain.ErrInvalid
		}
		if err := tx.Exec("UPDATE ai.attempt SET receipt=?::jsonb,digest=?,state='received',received_at=clock_timestamp() WHERE id=?", string(raw), hash, attempt).Error; err != nil {
			return err
		}
		if err := tx.Exec("UPDATE ai.request SET state='received',updated_at=clock_timestamp() WHERE id=? AND state IN ('sending','pending','unknown')", request).Error; err != nil {
			return err
		}
		kind := SettlementKind
		if model.RequiresDelivery() {
			kind = DeliveryKind
		}
		return taskruntime.Enqueue(ctx, tx, kind, request.String(), time.Now())
	})
}

// Settle uses the frozen sale, one hold and one settlement identity.
func (s *Store) Settle(ctx context.Context, id uuid.UUID) (domain.Record, error) {
	var record domain.Record
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row struct {
			ScopeID, ActorID   uuid.UUID
			ProjectID, RunID   *uuid.UUID
			Platform, Variable bool
			InputHash          string
			Contract           []byte
		}
		r := tx.Raw(`SELECT r.scope_id,r.actor_id,r.project_id,r.run_id,r.input_hash,r.contract,
		  EXISTS(SELECT 1 FROM ai.validation_attempt WHERE request_id=r.id) AS platform,
		  COALESCE(q.contract->'MediaEstimate'->>'Variable'='true',false) AS variable
		  FROM ai.request r LEFT JOIN ai.quote q ON q.id=r.id WHERE r.id=?`, id).Scan(&row)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrUnavailable
		}
		extraAllowed := false
		if row.Variable && !row.Platform {
			var err error
			extraAllowed, err = allowExtraCharge(tx, row.ScopeID, row.ActorID, row.ProjectID)
			if err != nil {
				return err
			}
		}
		var account walletBalance
		if !row.Platform {
			if err := lockWallet(tx, row.ScopeID, &account); err != nil {
				return err
			}
		}
		if err := tx.Exec("SELECT id FROM ai.request WHERE id=? FOR UPDATE", id).Error; err != nil {
			return err
		}
		var err error
		record, err = scanRecord(tx, id)
		if err != nil {
			return err
		}
		if record.State == "settled" || record.State == "released" {
			return nil
		}
		if record.Receipt == nil {
			return domain.ErrUnknown
		}
		var model domain.Model
		if json.Unmarshal(row.Contract, &model) != nil {
			return domain.ErrInvalid
		}
		call := domain.Call{ID: id, Scope: row.ScopeID, Actor: row.ActorID, Hash: row.InputHash}
		if row.ProjectID != nil {
			call.Project = *row.ProjectID
		}
		if row.RunID != nil {
			call.Run = *row.RunID
		}
		if !row.Platform && record.Receipt.DeliveryFailed && model.UsesVideoDeliveryMeter() {
			return releaseHeld(tx, call, &record)
		}
		if model.UsesOutputVideoDuration() && record.Receipt.PurchasePending {
			measured, err := measureDeliveredVideo(tx, id, record.Receipt, row.Variable)
			if err != nil || !measured {
				return err
			}
		}
		if record.Receipt.PurchasePending || model.VideoMetering != nil && !record.Receipt.Usage.IsVideoUsage() {
			return nil
		}
		outputs := 1
		if model.RequiresDelivery() && !model.UsesOutputVideoDuration() {
			kind := "video"
			if model.Capability == "image.generate" {
				kind = "image"
				outputs = 0
				for _, pixels := range record.Receipt.Usage.ImagePixels {
					if pixels > 0 {
						outputs++
					}
				}
			}
			ready, err := deliveryReady(tx, id, kind, outputs, row.Variable)
			if err != nil || !ready {
				return err
			}
		}
		if row.Platform {
			if !record.Receipt.PurchaseEstimated {
				if err := closeValidation(tx, id, record.Receipt.PurchaseMicros); err != nil {
					return err
				}
			}
		} else if err := settleWallet(tx, call, model, account, &record, extraAllowed); err != nil {
			return err
		}
		if row.Variable && model.RequiresDelivery() {
			if err := publishSettledMedia(tx, id, outputs); err != nil {
				return err
			}
		}
		if err := tx.Exec("UPDATE ai.request SET state='settled',updated_at=clock_timestamp() WHERE id=?", id).Error; err != nil {
			return err
		}
		if model.Protocol == "media" && !model.RequiresDelivery() {
			var flags struct {
				ReconciliationOnly bool `json:"reconciliation_only"`
			}
			_ = json.Unmarshal(record.Receipt.Body, &flags)
			if !flags.ReconciliationOnly {
				if err := taskruntime.Enqueue(ctx, tx, "ai.deliver", id.String(), time.Now()); err != nil {
					return err
				}
			}
		}
		record.State = "settled"
		return nil
	})
	if err == nil && s.heatmapInvalidator != nil && record.State == "settled" && record.Scope != uuid.Nil {
		_ = s.heatmapInvalidator.InvalidateScope(ctx, record.Scope)
	}
	return record, err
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

var _ application.Store = (*Store)(nil)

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
