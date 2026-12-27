package postgres

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type controlDecisionInsertRow struct {
	DecisionID            uuid.UUID        `gorm:"column:decision_id"`
	RootRunID             uuid.UUID        `gorm:"column:root_run_id"`
	RequestID             uuid.UUID        `gorm:"column:request_id"`
	InputHash             string           `gorm:"column:input_hash"`
	AuthorizationRevision int64            `gorm:"column:authorization_revision"`
	Action                string           `gorm:"column:action"`
	Body                  platformdb.JSONB `gorm:"column:body"`
	NextAttemptAt         *time.Time       `gorm:"column:next_attempt_at;default:(-)"`
}

func (controlDecisionInsertRow) TableName() string {
	return "agent_business.control_decision"
}

type quiescedReceiptRow struct {
	DecisionID            uuid.UUID `gorm:"column:decision_id"`
	ReceiptID             uuid.UUID `gorm:"column:receipt_id"`
	RootRunID             uuid.UUID `gorm:"column:root_run_id"`
	ContinuationID        uuid.UUID `gorm:"column:continuation_id"`
	OwnerEpoch            int64     `gorm:"column:owner_epoch"`
	AuthorizationRevision int64     `gorm:"column:authorization_revision"`
	GrantID               uuid.UUID `gorm:"column:grant_id"`
}

func (quiescedReceiptRow) TableName() string {
	return "agent_business.quiesced_receipt"
}

// Decide records an authorized control decision with its permanent request identity.
func (s *Store) Decide(ctx context.Context, actor identity.Principal, pid, rid uuid.UUID, in domain.DecisionInput) (domain.Decision, error) {
	if err := in.Validate(); err != nil {
		return domain.Decision{}, err
	}
	var d domain.Decision
	var newApproval bool
	hash := domain.ContentHash(in)
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, rid)
		if err != nil {
			return err
		}
		if a.Scope.ActorID != actor.ID || a.Scope.ProjectID != pid || a.Scope.ScopeID != actor.ScopeID || a.Scope.OrgID != actor.OrgID {
			return domain.ErrNotFound
		}
		if err = s.request(tx, actor, pid, in.Action == "approve" || in.Action == "resume"); err != nil {
			return err
		}
		var old struct {
			InputHash string
			Body      []byte
		}
		q := tx.Table("agent_business.control_decision").
			Select("input_hash, body").
			Where("root_run_id = ? AND request_id = ?", rid, in.RequestID).
			Scan(&old)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 1 {
			if old.InputHash != hash {
				return domain.ErrConflict
			}
			return json.Unmarshal(old.Body, &d)
		}
		d, err = a.Decide(in, uuid.New())
		if err != nil {
			return err
		}
		if in.Action == "approve" {
			if err = s.approve(tx, a, in); err != nil {
				return err
			}
		}
		body, err := json.Marshal(d)
		if err != nil {
			return err
		}
		record := controlDecisionInsertRow{
			DecisionID:            d.DecisionID,
			RootRunID:             rid,
			RequestID:             in.RequestID,
			InputHash:             hash,
			AuthorizationRevision: d.AuthorizationRevision,
			Action:                in.Action,
			Body:                  platformdb.JSONB(body),
		}
		// Another API process may still target an Agent release that cannot
		// verify this version of the signed quote. Give this API the first
		// delivery window. The outbox remains recoverable if this process exits.
		if in.Action == "approve" {
			fallback := s.now().Add(5 * time.Second)
			record.NextAttemptAt = &fallback
			newApproval = true
		}
		if err = tx.Create(&record).Error; err != nil {
			return err
		}
		return tx.Table("agent_business.run_authorization").
			Where("root_run_id = ?", rid).
			Updates(map[string]any{
				"authorization_revision": d.AuthorizationRevision,
				"barrier":                true,
				"terminal":               in.Action == "stop",
				"current_decision_id":    d.DecisionID,
			}).Error
	})
	if err == nil && newApproval {
		// Only committed IDs are hints. A full buffer falls back to polling.
		select {
		case s.localApprovals <- d.DecisionID:
		default:
		}
	}
	return d, err
}

func (s *Store) approve(tx *gorm.DB, a domain.Authority, in domain.DecisionInput) error {
	if in.ProposalID == uuid.Nil || in.CandidateHash == "" || s.validator == nil {
		return domain.ErrUnavailable
	}
	var row struct {
		Body          []byte
		CandidateHash string
	}
	currentProposal := tx.Session(&gorm.Session{NewDB: true}).
		Table("agent_business.run_authorization").
		Select("current_proposal_id").
		Where("root_run_id = ?", a.RootRunID)
	q := tx.Table("agent_business.proposal").
		Select("body, candidate_hash").
		Where("proposal_id = ? AND root_run_id = ? AND proposal_id = (?)", in.ProposalID, a.RootRunID, currentProposal).
		Scan(&row)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 || row.CandidateHash != in.CandidateHash {
		return domain.ErrConflict
	}
	var p domain.ProposalInput
	if json.Unmarshal(row.Body, &p) != nil {
		return domain.ErrInvalid
	}
	return s.validator(tx).ValidateProposal(tx.Statement.Context, a.Scope, p)
}

// Quiesce records stopped execution before admitting an authorized continuation.
func (s *Store) Quiesce(ctx context.Context, rid uuid.UUID, in domain.QuiescedReceipt) (domain.Grant, error) {
	if in.ReceiptID == uuid.Nil || in.DecisionID == uuid.Nil || in.OwnerEpoch < 1 || in.OwnerEpoch > 9007199254740991 || in.ContinuationID != domain.ContinuationID(rid, in.DecisionID) {
		return domain.Grant{}, domain.ErrInvalid
	}
	expiry, err := grantExpiry(s.now(), in.LeaseUntil)
	if err != nil {
		return domain.Grant{}, err
	}
	var g domain.Grant
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, rid)
		if err != nil {
			return err
		}
		if err = s.worker(tx, a); err != nil {
			return err
		}
		if a.Terminal {
			return domain.ErrTerminal
		}
		if a.Current == nil || a.Current.DecisionID != in.DecisionID || a.AuthorizationRevision != in.AuthorizationRevision || a.OwnerEpoch != in.OwnerEpoch || (a.Current.Action != "approve" && a.Current.Action != "resume") {
			return domain.ErrConflict
		}
		var old struct {
			ReceiptID, ContinuationID, GrantID uuid.UUID
			OwnerEpoch, AuthorizationRevision  int64
		}
		q := tx.Table("agent_business.quiesced_receipt").
			Select("receipt_id, continuation_id, grant_id, owner_epoch, authorization_revision").
			Where("decision_id = ?", in.DecisionID).
			Scan(&old)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 1 {
			if old.ReceiptID != in.ReceiptID || old.ContinuationID != in.ContinuationID || old.AuthorizationRevision != in.AuthorizationRevision || old.OwnerEpoch > in.OwnerEpoch {
				return domain.ErrConflict
			}
			if a.Barrier || a.SubmissionID != in.ContinuationID {
				return domain.ErrConflict
			}
			// The original durable proof already opened this one continuation. A new
			// registered owner recovers that grant after a lost response; it cannot
			// invent another proof, segment or approval. Earlier owners stay fenced.
			g, err = s.issue(tx, a, in.ContinuationID, in.OwnerEpoch, expiry)
			if err != nil {
				return err
			}
			if old.OwnerEpoch < in.OwnerEpoch {
				updated := tx.Table("agent_business.quiesced_receipt").
					Where("decision_id = ? AND receipt_id = ? AND continuation_id = ? AND owner_epoch = ? AND authorization_revision = ?",
						in.DecisionID, in.ReceiptID, in.ContinuationID, old.OwnerEpoch, in.AuthorizationRevision).
					Updates(map[string]any{
						"owner_epoch": in.OwnerEpoch,
						"grant_id":    g.GrantID,
					})
				if updated.Error != nil {
					return updated.Error
				}
				if updated.RowsAffected != 1 {
					return domain.ErrConflict
				}
			}
			return nil
		}
		var active int64
		if err = tx.Table("agent_business.call_receipt").
			Where("root_run_id = ? AND status = ?", rid, domain.CallStatusInFlight).
			Count(&active).Error; err != nil {
			return err
		}
		if active > 0 {
			return domain.ErrBlocked
		}
		if !a.UsesWallet() && a.ReservedMicros > a.BudgetMicros {
			return domain.ErrBudget
		}
		g, err = s.issue(tx, a, in.ContinuationID, in.OwnerEpoch, expiry)
		if err != nil {
			return err
		}
		if err = tx.Create(&quiescedReceiptRow{
			DecisionID:            in.DecisionID,
			ReceiptID:             in.ReceiptID,
			RootRunID:             rid,
			ContinuationID:        in.ContinuationID,
			OwnerEpoch:            in.OwnerEpoch,
			AuthorizationRevision: in.AuthorizationRevision,
			GrantID:               g.GrantID,
		}).Error; err != nil {
			return err
		}
		return tx.Table("agent_business.run_authorization").
			Where("root_run_id = ?", rid).
			Updates(map[string]any{
				"submission_id": in.ContinuationID,
				"barrier":       false,
			}).Error
	})
	return g, err
}

// Acknowledge records the runtime's application of a durable control decision.
func (s *Store) Acknowledge(ctx context.Context, rid uuid.UUID, in domain.AppliedReceipt) error {
	if err := in.Validate(); err != nil {
		return err
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, rid)
		if err != nil {
			return err
		}
		var row struct {
			AuthorizationRevision int64
			Action, DeliveryState string
			AppliedReceipt        []byte
		}
		q := tx.Table("agent_business.control_decision").
			Select("authorization_revision, action, delivery_state, applied_receipt").
			Where("root_run_id = ? AND decision_id = ?", rid, in.DecisionID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 || row.AuthorizationRevision != in.AuthorizationRevision {
			return domain.ErrConflict
		}
		if len(row.AppliedReceipt) > 0 {
			var old domain.AppliedReceipt
			if json.Unmarshal(row.AppliedReceipt, &old) != nil {
				return domain.ErrInvalid
			}
			if old != in {
				return domain.ErrConflict
			}
			return nil
		}
		if err = in.CheckRevision(a.AuthorizationRevision); err != nil {
			return err
		}
		if in.Status == "applied" && (row.Action == "approve" || row.Action == "resume") {
			var count int64
			if err = tx.Table("agent_business.quiesced_receipt").
				Where("decision_id = ?", in.DecisionID).
				Count(&count).Error; err != nil {
				return err
			}
			if count != 1 {
				return domain.ErrBlocked
			}
		}
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		return tx.Table("agent_business.control_decision").
			Where("decision_id = ?", in.DecisionID).
			Updates(map[string]any{
				"delivery_state":  in.Status,
				"applied_receipt": platformdb.JSONB(raw),
				"lease_until":     nil,
			}).Error
	})
}

// ClaimDecision claims one due control decision for delivery.
func (s *Store) ClaimDecision(ctx context.Context, now time.Time) (app.DecisionClaim, bool, error) {
	select {
	case id := <-s.localApprovals:
		if d, ok, err := s.claimDecision(ctx, now, id); err != nil || ok {
			return d, ok, err
		}
	default:
	}
	return s.claimDecision(ctx, now, uuid.Nil)
}

func (s *Store) claimDecision(ctx context.Context, now time.Time, local uuid.UUID) (app.DecisionClaim, bool, error) {
	var d app.DecisionClaim
	found := false
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row struct {
			DecisionID uuid.UUID
			RootRunID  uuid.UUID
			Attempts   int
			Body       []byte
		}
		due := tx.Table("agent_business.control_decision")
		if local != uuid.Nil {
			// Never override an existing lease, a later retry or a final receipt.
			due = due.Where("decision_id = ? AND action = 'approve' AND delivery_state = 'pending' AND attempts = 0", local)
		} else {
			due = due.Where("(delivery_state = 'pending' AND next_attempt_at <= ?) OR (delivery_state = 'leased' AND lease_until <= ?)", now, now)
		}
		q := due.Select("decision_id, root_run_id, attempts, body").
			Order("next_attempt_at, decision_id").
			Limit(1).
			Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return nil
		}
		if json.Unmarshal(row.Body, &d.Decision) != nil || d.DecisionID != row.DecisionID || d.RootRunID != row.RootRunID {
			return domain.ErrInvalid
		}
		if err := tx.Table("agent_business.control_decision").
			Where("decision_id = ?", row.DecisionID).
			Updates(map[string]any{
				"delivery_state": "leased",
				"lease_until":    now.Add(30 * time.Second),
				"attempts":       gorm.Expr("attempts + 1"),
			}).Error; err != nil {
			return err
		}
		d.Attempt = row.Attempts + 1
		found = true
		return nil
	})
	return d, found, err
}

// RetryDecision schedules another delivery of the same durable decision.
func (s *Store) RetryDecision(ctx context.Context, claim app.DecisionClaim, next time.Time) error {
	return s.db.WithContext(ctx).Table("agent_business.control_decision").
		Where("decision_id = ? AND root_run_id = ? AND attempts = ? AND delivery_state = 'leased'", claim.DecisionID, claim.RootRunID, claim.Attempt).
		Updates(map[string]any{
			"delivery_state":  "pending",
			"next_attempt_at": next,
			"lease_until":     nil,
		}).Error
}
