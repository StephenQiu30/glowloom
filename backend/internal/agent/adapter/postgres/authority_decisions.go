package postgres

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// Decide records an authorized control decision with its permanent request identity.
func (s *Store) Decide(ctx context.Context, actor identity.Principal, pid, rid uuid.UUID, in domain.DecisionInput) (domain.Decision, error) {
	if err := in.Validate(); err != nil {
		return domain.Decision{}, err
	}
	var d domain.Decision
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
		q := tx.Raw(`SELECT input_hash,body FROM agent_business.control_decision WHERE root_run_id=? AND request_id=?`, rid, in.RequestID).Scan(&old)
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
		if err = tx.Exec(`INSERT INTO agent_business.control_decision(decision_id,root_run_id,request_id,input_hash,authorization_revision,action,body) VALUES(?,?,?,?,?,?,?::jsonb)`, d.DecisionID, rid, in.RequestID, hash, d.AuthorizationRevision, in.Action, string(body)).Error; err != nil {
			return err
		}
		return tx.Exec(`UPDATE agent_business.run_authorization SET authorization_revision=?,barrier=true,terminal=?,current_decision_id=? WHERE root_run_id=?`, d.AuthorizationRevision, in.Action == "stop", d.DecisionID, rid).Error
	})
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
	q := tx.Raw(`SELECT body,candidate_hash FROM agent_business.proposal WHERE proposal_id=? AND root_run_id=? AND proposal_id=(SELECT current_proposal_id FROM agent_business.run_authorization WHERE root_run_id=?)`, in.ProposalID, a.RootRunID, a.RootRunID).Scan(&row)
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
		q := tx.Raw(`SELECT receipt_id,continuation_id,grant_id,owner_epoch,authorization_revision FROM agent_business.quiesced_receipt WHERE decision_id=?`, in.DecisionID).Scan(&old)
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
				updated := tx.Exec(`UPDATE agent_business.quiesced_receipt SET owner_epoch=?,grant_id=? WHERE decision_id=? AND receipt_id=? AND continuation_id=? AND owner_epoch=? AND authorization_revision=?`, in.OwnerEpoch, g.GrantID, in.DecisionID, in.ReceiptID, in.ContinuationID, old.OwnerEpoch, in.AuthorizationRevision)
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
		if err = tx.Raw(`SELECT count(*) FROM agent_business.call_receipt WHERE root_run_id=? AND status=?`, rid, domain.CallStatusInFlight).Scan(&active).Error; err != nil {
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
		if err = tx.Exec(`INSERT INTO agent_business.quiesced_receipt(decision_id,receipt_id,root_run_id,continuation_id,owner_epoch,authorization_revision,grant_id) VALUES(?,?,?,?,?,?,?)`, in.DecisionID, in.ReceiptID, rid, in.ContinuationID, in.OwnerEpoch, in.AuthorizationRevision, g.GrantID).Error; err != nil {
			return err
		}
		return tx.Exec(`UPDATE agent_business.run_authorization SET submission_id=?,barrier=false WHERE root_run_id=?`, in.ContinuationID, rid).Error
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
		q := tx.Raw(`SELECT authorization_revision,action,delivery_state,applied_receipt FROM agent_business.control_decision WHERE root_run_id=? AND decision_id=? FOR UPDATE`, rid, in.DecisionID).Scan(&row)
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
			if err = tx.Raw(`SELECT count(*) FROM agent_business.quiesced_receipt WHERE decision_id=?`, in.DecisionID).Scan(&count).Error; err != nil {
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
		return tx.Exec(`UPDATE agent_business.control_decision SET delivery_state=?,applied_receipt=?::jsonb,lease_until=NULL WHERE decision_id=?`, in.Status, string(raw), in.DecisionID).Error
	})
}

// ClaimDecision claims one due control decision for delivery.
func (s *Store) ClaimDecision(ctx context.Context, now time.Time) (app.DecisionClaim, bool, error) {
	var d app.DecisionClaim
	found := false
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row struct {
			DecisionID uuid.UUID
			RootRunID  uuid.UUID
			Attempts   int
			Body       []byte
		}
		q := tx.Raw(`SELECT decision_id,root_run_id,attempts,body FROM agent_business.control_decision WHERE (delivery_state='pending' AND next_attempt_at<=?) OR (delivery_state='leased' AND lease_until<=?) ORDER BY next_attempt_at,decision_id LIMIT 1 FOR UPDATE SKIP LOCKED`, now, now).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return nil
		}
		if json.Unmarshal(row.Body, &d.Decision) != nil || d.DecisionID != row.DecisionID || d.RootRunID != row.RootRunID {
			return domain.ErrInvalid
		}
		if err := tx.Exec(`UPDATE agent_business.control_decision SET delivery_state='leased',lease_until=?,attempts=attempts+1 WHERE decision_id=?`, now.Add(30*time.Second), row.DecisionID).Error; err != nil {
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
	return s.db.WithContext(ctx).Exec(`UPDATE agent_business.control_decision SET delivery_state='pending',next_attempt_at=?,lease_until=NULL WHERE decision_id=? AND root_run_id=? AND attempts=? AND delivery_state='leased'`, next, claim.DecisionID, claim.RootRunID, claim.Attempt).Error
}
