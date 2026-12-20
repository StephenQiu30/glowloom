package agent

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

func loadShotDecision(tx *gorm.DB, authority domain.Authority, id uuid.UUID, lock bool) (shotProposal, app.ShotFieldDecision, error) {
	var row struct {
		Body          string
		Status        string
		Revision, Seq *string
	}
	query := `SELECT r.result::text body,COALESCE(d.decision,'pending') status,d.content_revision::text revision,d.commit_seq::text seq
 FROM agent_business.call_receipt r LEFT JOIN agent_business.canvas_field_decision d ON d.receipt_id=r.receipt_id
 WHERE r.receipt_id=? AND r.root_run_id=? AND r.name='canvas_shot_field_propose' AND r.status='completed'`
	// Lock the immutable receipt first, then read the decision in a fresh statement.
	// At READ COMMITTED a join snapshot taken before the lock can miss the winner.
	if lock {
		var key struct{ ReceiptID uuid.UUID }
		res := tx.Raw("SELECT receipt_id FROM agent_business.call_receipt WHERE receipt_id=? AND root_run_id=? AND name='canvas_shot_field_propose' FOR UPDATE", id, authority.RootRunID).Scan(&key)
		if res.Error != nil {
			return shotProposal{}, app.ShotFieldDecision{}, res.Error
		}
		if res.RowsAffected != 1 {
			return shotProposal{}, app.ShotFieldDecision{}, domain.ErrNotFound
		}
	}
	res := tx.Raw(query, id, authority.RootRunID).Scan(&row)
	if res.Error != nil {
		return shotProposal{}, app.ShotFieldDecision{}, res.Error
	}
	var proposal shotProposal
	if res.RowsAffected != 1 || json.Unmarshal([]byte(row.Body), &proposal) != nil || proposal.ID != id || authority.Scope.CanvasID == nil || proposal.ShotField.CanvasID != *authority.Scope.CanvasID {
		return shotProposal{}, app.ShotFieldDecision{}, domain.ErrNotFound
	}
	return proposal, app.ShotFieldDecision{ProposalID: id, Status: row.Status, ContentRevision: row.Revision, CommitSeq: row.Seq}, nil
}

// ShotFieldDecision reads or records the author's decision on a single field proposal.
func (b *Boundary) ShotFieldDecision(ctx context.Context, authority domain.Authority, id uuid.UUID, decision string) (app.ShotFieldDecision, error) {
	var out app.ShotFieldDecision
	if decision != "" && decision != "adopted" && decision != "discarded" {
		return out, domain.ErrInvalid
	}
	target, err := b.canvasTargetScope(ctx, b.db, authority.Scope)
	if err != nil {
		return out, err
	}
	db := b.db.WithContext(ctx)
	proposal, out, err := loadShotDecision(db, authority, id, false)
	p := proposal.ShotField
	if err != nil {
		return out, err
	}
	store := b.production(db)
	head, err := store.ReadYjsHead(ctx, app.Principal(target), p.CanvasID)
	if err != nil {
		return out, businessError(err)
	}
	if decision == "" {
		return out, nil
	}
	if !head.Writable {
		return out, domain.ErrNotFound
	}
	if out.Status != "pending" {
		if out.Status != decision {
			return out, domain.ErrConflict
		}
		return out, nil
	}
	if !b.hasCanvas() && decision == "adopted" {
		return out, domain.ErrUnavailable
	}
	for attempt := 0; attempt < 3; attempt++ {
		var prepared productionCommand
		if decision == "adopted" {
			state, e := store.LoadYjs(ctx, app.Principal(target), p.CanvasID)
			if e != nil {
				return out, businessError(e)
			}
			var op canvasdomain.Operation
			for _, node := range state.CommandDocument.Nodes {
				if node.ID == p.NodeID {
					op, e = shotFieldChange(node, p.Field, p.Before, p.After)
					break
				}
			}
			ops := []canvasdomain.Operation{op}
			if e == nil && proposal.Linked != nil {
				var update canvasdomain.Operation
				update, e = shotPromptChange(state.CommandDocument, p, proposal.Linked)
				ops = append(ops, update)
			}
			if e != nil || op.NodeID == uuid.Nil {
				_, stored, readErr := loadShotDecision(db, authority, id, false)
				if readErr != nil {
					return out, readErr
				}
				if stored.Status == decision {
					return stored, nil
				}
				if e != nil {
					return out, e
				}
				return out, domain.ErrNotFound
			}
			prepared, e = store.PrepareCommands(ctx, app.Principal(target), p.CanvasID, canvas.YjsCommandInput{CommandID: id, SessionID: authority.RootRunID, ExpectedRevision: state.CommandDocument.Revision, ExpectedCommitSeq: &state.CommitSeq, Operations: ops})
			if errors.Is(e, canvas.ErrYjsContention) {
				continue
			}
			if e != nil {
				return out, businessError(e)
			}
		}
		err = db.Transaction(func(tx *gorm.DB) error {
			_, current, e := loadShotDecision(tx, authority, id, true)
			if e != nil {
				return e
			}
			out = current
			if current.Status == decision {
				return nil
			}
			if current.Status != "pending" {
				return domain.ErrConflict
			}
			currentScope, e := b.canvasTargetScope(ctx, tx, authority.Scope)
			if e != nil {
				return e
			}
			owner := app.Principal(currentScope)
			s := b.production(tx)
			if decision == "adopted" {
				receipt, e := s.CommitCommands(ctx, owner, prepared)
				if e != nil {
					return e
				}
				if receipt.Status != canvas.YjsReceiptStatusAccepted {
					return canvas.ErrYjsContention
				}
				revision, seq := strconv.FormatInt(int64(receipt.ContentRevision), 10), strconv.FormatInt(int64(receipt.CommitSeq), 10)
				out.ContentRevision, out.CommitSeq = &revision, &seq
			} else {
				head, e := s.ReadYjsHead(ctx, owner, p.CanvasID)
				if e != nil {
					return e
				}
				if !head.Writable {
					return domain.ErrNotFound
				}
			}
			out.Status = decision
			return tx.Exec("INSERT INTO agent_business.canvas_field_decision(receipt_id,decision,content_revision,commit_seq) VALUES(?,?,?,?)", id, decision, out.ContentRevision, out.CommitSeq).Error
		})
		if errors.Is(err, canvas.ErrYjsContention) {
			continue
		}
		if err != nil {
			return out, businessError(err)
		}
		if decision == "adopted" && b.canvasNotify != nil {
			b.canvasNotify(p.CanvasID)
		}
		return out, nil
	}
	return out, domain.ErrConflict
}
