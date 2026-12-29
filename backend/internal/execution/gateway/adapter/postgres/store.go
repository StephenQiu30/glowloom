// Package postgres persists the rebuilt AI facts and one funds lifecycle.
package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// Authority retains live Identity/Creation locks in the same transaction.
type Authority func(context.Context, *gorm.DB, identity.Principal, uuid.UUID, uuid.UUID, bool) error

// HeatmapInvalidator evicts cached credit activity projections after balance or spend mutations.
type HeatmapInvalidator interface {
	InvalidateScope(context.Context, uuid.UUID) error
}

// Store never delegates model consumption to legacy operation or billing tables.
type Store struct {
	approvedSDK        bool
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

var _ application.Store = (*Store)(nil)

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
		Receipt, Reconciliation, OutputDurationEvidence            platformdb.JSONB
		Created                                                    time.Time
	}
	r := tx.Table("ai.request AS r").
		Select(`r.id, r.origin, r.contract->>'protocol' AS protocol, r.scope_id AS scope, r.model_id, r.release_id, r.state,
			COALESCE(h.amount, 0) AS held,
			EXISTS(SELECT 1 FROM ai.money_event WHERE request_id = r.id AND kind = 'correction') AS corrected,
			COALESCE(h.charged, 0) AS charged,
			COALESCE(h.authorized, h.amount, 0) AS authorized,
			COALESCE(h.extra_charged, 0) AS extra_charged,
			COALESCE(h.overage, 0) AS overage,
			h.sale_micros,
			COALESCE(h.released, 0) AS released,
			r.created_at AS created,
			a.receipt, a.output_duration_evidence, evidence.evidence AS reconciliation`).
		Joins("LEFT JOIN ai.hold h ON h.request_id = r.id").
		Joins("LEFT JOIN LATERAL (SELECT id, receipt, output_duration_evidence FROM ai.attempt WHERE request_id = r.id AND receipt IS NOT NULL ORDER BY number DESC LIMIT 1) a ON true").
		Joins("LEFT JOIN ai.reconciliation evidence ON evidence.attempt_id = a.id AND evidence.request_id = r.id").
		Where("r.id = ?", id).
		Scan(&row)
	if r.Error != nil {
		return domain.Record{}, r.Error
	}
	if r.RowsAffected != 1 {
		return domain.Record{}, domain.ErrUnavailable
	}
	result := domain.Record{
		ID:           row.ID,
		Origin:       row.Origin,
		Protocol:     row.Protocol,
		ReleaseID:    row.ReleaseID,
		Corrected:    row.Corrected,
		Scope:        row.Scope,
		ModelID:      row.ModelID,
		State:        row.State,
		Held:         row.Held,
		Authorized:   row.Authorized,
		ExtraCharged: row.ExtraCharged,
		Overage:      row.Overage,
		SaleMicros:   row.SaleMicros,
		Charged:      row.Charged,
		Released:     row.Released,
		Created:      row.Created,
	}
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
	if err := ensureAccount(tx, scope); err != nil {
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
	r := tx.Table("ai.money_event").
		Select("id, source_hash").
		Where("scope_id = ? AND event_key = ?", scope, eventKey).
		Scan(&prior)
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
	if err := tx.Table("ai.money_event").Create(map[string]any{
		"id":               eventID,
		"scope_id":         scope,
		"actor_id":         s.actor.ID,
		"source_reference": reference,
		"event_key":        eventKey,
		"kind":             "grant",
		"available_delta":  credits,
		"held_delta":       0,
		"spent_delta":      0,
		"source_hash":      hash,
	}).Error; err != nil {
		return uuid.Nil, err
	}
	r = tx.Table("ai.account").
		Where("scope_id = ? AND version = ?", scope, account.Version).
		Updates(map[string]any{
			"available": account.Available + credits,
			"version":   gorm.Expr("version + 1"),
		})
	if r.Error != nil {
		return uuid.Nil, r.Error
	}
	if r.RowsAffected != 1 {
		return uuid.Nil, domain.ErrConflict
	}
	return eventID, nil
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
	return tx.Table("ai.money_event").Create(map[string]any{
		"id":              uuid.New(),
		"scope_id":        call.Scope,
		"actor_id":        call.Actor,
		"request_id":      call.ID,
		"event_key":       key,
		"kind":            kind,
		"available_delta": available,
		"held_delta":      held,
		"spent_delta":     spent,
		"source_hash":     call.Hash,
	}).Error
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
	if err := tx.Table("ai.budget").
		Select("id, limit_credits, held, spent").
		Where("scope_id = ? AND id IN ?", call.Scope, ids).
		Order("id").
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&rows).Error; err != nil {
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
		if err := tx.Table("ai.budget").
			Where("scope_id = ? AND id = ?", call.Scope, row.ID).
			Updates(map[string]any{
				"held":  row.Held + hold,
				"spent": row.Spent + spent,
			}).Error; err != nil {
			return budgetUse{}, err
		}
	}
	return applied, nil
}
