package postgres

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// Propose records a candidate under the current grant and business validator.
func (s *Store) Propose(ctx context.Context, in domain.ProposalInput) (domain.Proposal, error) {
	if in.RequestID == uuid.Nil || !json.Valid(in.Candidate) || in.CandidateHash != domain.Hash(in.Candidate) || in.BudgetMicros < 0 {
		return domain.Proposal{}, domain.ErrInvalid
	}
	hash := domain.ContentHash(struct {
		RunID, SubmissionID, RequestID uuid.UUID
		CandidateHash                  string
		CanvasRevision                 int64
		PriceVersion                   string
		BudgetMicros                   int64
		Candidate                      json.RawMessage
	}{in.Grant.RootRunID, in.Grant.SubmissionID, in.RequestID, in.CandidateHash, in.CanvasRevision, in.PriceVersion, in.BudgetMicros, in.Candidate})
	var p domain.Proposal
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, in.Grant.RootRunID)
		if err != nil {
			return err
		}
		if err = s.worker(tx, a); err != nil {
			return err
		}
		var old struct {
			Body                  []byte
			ProposalID            uuid.UUID
			InputHash             string
			AuthorizationRevision int64
		}
		q := tx.Raw(`SELECT * FROM agent_business.proposal WHERE root_run_id=? AND request_id=?`, a.RootRunID, in.RequestID).Scan(&old)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 1 {
			if old.InputHash != hash {
				return domain.ErrConflict
			}
			p = domain.Proposal{ProposalID: old.ProposalID, RootRunID: a.RootRunID, AuthorizationRevision: old.AuthorizationRevision}
			if json.Unmarshal(old.Body, &p.ProposalInput) != nil {
				return domain.ErrInvalid
			}
			p.Control.Terminate = true
			return nil
		}
		if _, err = s.validate(tx, a, in.Grant); err != nil {
			return err
		}
		segment, err := app.SelectedVideoSegment(a.ModelSelection)
		if err != nil {
			return err
		}
		if segment != nil {
			return domain.ErrBlocked
		}
		if in.BudgetMicros > spendableMicros(a) {
			return domain.ErrBudget
		}
		p = domain.Proposal{ProposalID: uuid.New(), RootRunID: a.RootRunID, AuthorizationRevision: a.AuthorizationRevision + 1, ProposalInput: in}
		p.Control.Terminate = true
		body, err := json.Marshal(in)
		if err != nil {
			return err
		}
		if err = tx.Exec(`INSERT INTO agent_business.proposal(proposal_id,root_run_id,request_id,input_hash,candidate_hash,body,authorization_revision) VALUES(?,?,?,?,?,?::jsonb,?)`, p.ProposalID, a.RootRunID, in.RequestID, hash, in.CandidateHash, string(body), p.AuthorizationRevision).Error; err != nil {
			return err
		}
		return tx.Exec(`UPDATE agent_business.run_authorization SET authorization_revision=?,barrier=true,current_proposal_id=? WHERE root_run_id=?`, p.AuthorizationRevision, p.ProposalID, a.RootRunID).Error
	})
	return p, err
}

// ApprovedProposalInTransaction proves that the current candidate was explicitly
// approved. It is consumed by a formally bound paid command, never by the model.
func (s *Store) ApprovedProposalInTransaction(tx *gorm.DB, g domain.Grant) (domain.ProposalInput, error) {
	a, err := s.load(tx, g.RootRunID)
	if err != nil {
		return domain.ProposalInput{}, err
	}
	if _, err = s.validate(tx, a, g); err != nil {
		return domain.ProposalInput{}, err
	}
	var row struct {
		Body       []byte
		ProposalID uuid.UUID
	}
	q := tx.Raw(`SELECT p.proposal_id,p.body FROM agent_business.proposal p JOIN agent_business.run_authorization a ON a.current_proposal_id=p.proposal_id WHERE a.root_run_id=? AND EXISTS(SELECT 1 FROM agent_business.control_decision d WHERE d.root_run_id=a.root_run_id AND d.action='approve' AND d.body->>'proposal_id'=p.proposal_id::text AND d.authorization_revision<=a.authorization_revision)`, a.RootRunID).Scan(&row)
	if q.Error != nil {
		return domain.ProposalInput{}, q.Error
	}
	if q.RowsAffected != 1 {
		return domain.ProposalInput{}, domain.ErrBlocked
	}
	var p domain.ProposalInput
	if json.Unmarshal(row.Body, &p) != nil {
		return p, domain.ErrInvalid
	}
	return p, nil
}

// ProposeInTransaction joins a formal tool command and its approval barrier in
// the caller's transaction. Nested GORM transactions are savepoints, not RPCs.
func (s *Store) ProposeInTransaction(tx *gorm.DB, in domain.ProposalInput) (domain.Proposal, error) {
	bound := *s
	bound.db = tx
	return bound.Propose(tx.Statement.Context, in)
}
