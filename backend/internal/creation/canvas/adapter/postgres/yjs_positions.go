package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"math"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// CommitPositions accepts only a placement-only runtime observation against
// the exact checkpoint. It neither loads the remaining graph nor rewrites
// unrelated fields. All SQL is inside the existing admission transaction.
func (s *Store) CommitPositions(ctx context.Context, a identity.Principal, b application.PositionBase, input application.YjsUpdate, c application.PositionCandidate) (application.YjsReceipt, bool, error) {
	var installed bool
	var result application.YjsReceipt
	id := b.DocumentID
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		p, err := documentProject(tx, id)
		if err != nil {
			return err
		}
		if err = s.authorize(tx, a, p, true); err != nil {
			return err
		}
		doc, err := loadHeader(tx, id, true)
		if err != nil {
			return err
		}
		replay, err := yjsReceipt(tx, a, id, input)
		if err != nil {
			return err
		}
		if replay != nil {
			result = *replay
			return nil
		}
		row, err := loadYjsRow(tx, id, false)
		if err != nil {
			return err
		}
		if row.DocumentID != id || row.Epoch != input.Epoch || row.Epoch != b.Epoch ||
			row.WriterTerm != int64(b.WriterTerm) || row.CommitSeq != int64(b.CommitSeq) ||
			row.StateID != b.CheckpointID || row.GraphHash != b.GraphHash || doc.ProjectID != p ||
			doc.Revision != int64(b.Revision) || doc.Revision != row.ContentRevision || doc.SchemaVersion != application.SchemaVersion {
			return application.ErrYjsContention
		}
		if row.CommitSeq == math.MaxInt64 || row.ContentRevision == math.MaxInt64 ||
			!validAnchor(b.Anchor, b.CommitSeq, b.Revision) ||
			input.Guard == nil || input.ReviewSeq != nil || len(c.Moves) == 0 || len(c.Moves) > 32 {
			return application.ErrYjsContention
		}
		// A causal-only commit may have superseded this revision's binary.
		// Only start a chain where an immutable version owns the exact full state.
		if b.CommitSeq == b.Anchor.CommitSeq {
			var anchored bool
			if err = tx.Raw(`SELECT EXISTS(SELECT 1 FROM canvas.collab_version WHERE document_id=? AND epoch=? AND revision=? AND commit_seq=? AND state_id=?)`, id, row.Epoch, doc.Revision, row.CommitSeq, row.StateID).Scan(&anchored).Error; err != nil {
				return err
			}
			if !anchored ||
				row.StateID != b.Anchor.CheckpointID {
				return application.ErrYjsContention
			}
		}
		ids := make([]uuid.UUID, 0, len(c.Moves))
		groups := &application.YjsConflictGroups{}
		for _, m := range c.Moves {
			ids = append(ids, m.ID)
			prefix := "node/" + m.ID.String() + "/"
			groups.Reads = append(groups.Reads, prefix+"life", prefix+"media")
			groups.Writes = append(groups.Writes, prefix+"geometry")
		}
		if code, e := checkYjsFieldVersions(tx, a.ID, row, input, groups); e != nil {
			return e
		} else if code != "" {
			result = application.YjsReceipt{Epoch: row.Epoch, CommitSeq: b.CommitSeq, ContentRevision: b.Revision, GraphHash: b.GraphHash, UpdateID: input.UpdateID, PayloadHash: input.PayloadHash, Status: application.YjsReceiptStatusRejected, Code: code}
			return storeYjsReceipt(tx, a, id, input, result, nil)
		}
		if err = loadPositionNodes(tx, &doc, ids, true); err != nil {
			return err
		}
		ops, out, err := domain.ApplyPositions(doc, c.Moves)
		if err != nil {
			return application.ErrYjsContention
		}
		// The immutable anchor retains the rest of the graph. No reference
		// outside the locked nodes is republished by a placement patch.
		refs, err := projectionRetainedMedia(doc)
		if err != nil {
			return err
		}
		if s.independent {
			if err = FenceAssetReferences(tx, refs); err != nil {
				return err
			}
		}
		if err = tx.Exec(`SELECT set_config('glowloom.yjs_document_id',?,true)`, id.String()).Error; err != nil {
			return err
		}
		updated := out.Document
		updated.Revision++
		updated.OperationVersion = application.OperationVersion
		for _, n := range updated.Nodes {
			write := tx.Exec(`UPDATE canvas.node SET x=?,y=?,update_time=now() WHERE document_id=? AND id=? AND parent_id IS NULL AND last_operation_id IS NULL AND NOT is_delete`, n.X, n.Y, id, n.ID)
			if write.Error != nil {
				return write.Error
			}
			if write.RowsAffected != 1 {
				return application.ErrYjsContention
			}
		}
		if err = tx.Exec(`UPDATE canvas.document SET revision=?,operation_version=1,update_time=now() WHERE id=?`, updated.Revision, id).Error; err != nil {
			return err
		}
		out.Document = updated
		plan := application.YjsProjection{Operations: ops, Outcome: out}
		if _, err = s.recordProjection(ctx, tx, a, doc, input, plan, refs); err != nil {
			if projectionBusinessCode(err) != "" {
				return application.ErrYjsContention
			}
			return err
		}
		if err = appendPositionVersion(tx, a, p, row, input, b, c, groups); err != nil {
			return err
		}
		result = application.YjsReceipt{Epoch: row.Epoch, CommitSeq: b.CommitSeq + 1, ContentRevision: b.Revision + 1, GraphHash: c.GraphHash, UpdateID: input.UpdateID, PayloadHash: input.PayloadHash, Status: application.YjsReceiptStatusAccepted, Effect: "VISIBLE_CHANGE", Update: input.Update}
		// Store only the coordinates and header. In particular a large text
		// body must not turn a placement into an oversized delta or receipt.
		updated.Nodes = nil
		updated.Edges = []domain.Edge{}
		delta := &application.YjsProjectionDelta{FromRevision: b.Revision, Document: application.Snapshot(updated), Positions: c.Moves}
		installed = true
		return storeYjsReceipt(tx, a, id, input, result, delta)
	})
	return result, installed && err == nil, err
}

func appendPositionVersion(tx *gorm.DB, a identity.Principal, project uuid.UUID, row yjsRow, input application.YjsUpdate, b application.PositionBase, c application.PositionCandidate, groups *application.YjsConflictGroups) error {
	if b.Checkpoint() != (len(c.Folded) != 0) {
		return fmt.Errorf("position checkpoint boundary mismatch")
	}
	marker := positionMarker{PositionAnchor: b.Anchor, Folded: c.Folded, FoldedHash: c.FoldedHash}
	state, err := marker.encode()
	if err != nil {
		return err
	}
	id := b.DocumentID
	revision := row.ContentRevision + 1
	if err := commitYjsHead(tx, a, row, project, input, row.CommitSeq+1, revision, c.NextID, state, c.GraphHash, input.Update, groups); err != nil {
		return err
	}
	v := positionVersion{BaseRevision: b.Anchor.Revision, Moves: c.Moves, Folded: b.Checkpoint()}
	if v.Folded {
		v.Moves, err = positionChanges(tx, id, b.Epoch, b.Anchor.Revision, b.Revision, c.Moves)
		if err != nil {
			return err
		}
	}
	patch, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return tx.Exec(`INSERT INTO canvas.collab_version(id,document_id,epoch,revision,document_json,actor_id,reason,writer_term,commit_seq,state_id,graph_hash)
   VALUES(?,?,?,?,?::jsonb,?,'accepted',?,?,?,?)`, uuid.New(), id, row.Epoch, revision, string(patch), a.ID, row.WriterTerm, row.CommitSeq+1, c.NextID, c.GraphHash).Error
}

func loadPositionNodes(tx *gorm.DB, doc *domain.Document, ids []uuid.UUID, lock bool) error {
	query := `SELECT id,title,node_type,node_action,ref_type,ref_id,config,x,y,width,height,parent_id,z_index,last_operation_id,COALESCE(input_revision,0) AS input_revision,content_version FROM canvas.node WHERE document_id=? AND NOT is_delete AND id IN ? ORDER BY id`
	if lock {
		query += " FOR UPDATE"
	}
	var nodes []nodeRow
	if err := tx.Raw(query, doc.ID, ids).Scan(&nodes).Error; err != nil {
		return err
	}
	return appendNodes(doc, nodes)
}
