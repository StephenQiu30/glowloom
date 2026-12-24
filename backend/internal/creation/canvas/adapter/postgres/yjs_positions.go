package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// CommitPositions accepts only a single kind of incremental edit against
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
			input.Guard == nil || input.ReviewSeq != nil ||
			(b.CheckGuard && !c.ChecksOnly(b, input)) || (!b.CheckGuard && !c.ValidFor(b, input)) {
			return application.ErrYjsContention
		}
		// A causal-only commit may have superseded this revision's binary.
		// Only start a chain where an immutable version owns the exact full state.
		if b.CommitSeq == b.Anchor.CommitSeq {
			var hit int
			anchored := tx.Table("canvas.collab_version").
				Select("1").
				Where("document_id = ? AND epoch = ? AND revision = ? AND commit_seq = ? AND state_id = ?",
					id, row.Epoch, doc.Revision, row.CommitSeq, row.StateID).
				Limit(1).
				Scan(&hit)
			if anchored.Error != nil {
				return anchored.Error
			}
			if anchored.RowsAffected == 0 ||
				row.StateID != b.Anchor.CheckpointID {
				return application.ErrYjsContention
			}
		}
		ids := make([]uuid.UUID, 0, len(c.Moves)+len(c.Sizes)+len(c.GuardTargets))
		ids = append(ids, c.GuardTargets...)
		groups := &application.YjsConflictGroups{}
		for _, m := range c.Moves {
			ids = append(ids, m.ID)
		}
		for _, m := range c.Sizes {
			ids = append(ids, m.ID)
		}
		for _, target := range ids {
			prefix := "node/" + target.String() + "/"
			groups.Reads = append(groups.Reads, prefix+"life", prefix+"media")
			groups.Writes = append(groups.Writes, prefix+"geometry")
		}
		if c.Text != nil {
			ids = append(ids, c.Text.ID)
			groups = c.Text.Groups
		}
		if code, e := checkYjsFieldVersions(tx, a.ID, row, input, groups); e != nil {
			return e
		} else if code != "" {
			result = application.YjsReceipt{Epoch: row.Epoch, CommitSeq: b.CommitSeq, ContentRevision: b.Revision, GraphHash: b.GraphHash, UpdateID: input.UpdateID, PayloadHash: input.PayloadHash, Status: application.YjsReceiptStatusRejected, Code: code}
			return storeYjsReceipt(tx, a, id, input, result, nil)
		}
		if b.CheckGuard {
			return nil
		}
		if err = loadPositionNodes(tx, &doc, ids, true); err != nil {
			return err
		}
		if err = setYjsDocumentID(tx, id); err != nil {
			return err
		}
		var updated domain.Document
		var texts []textVersion
		if c.Text != nil {
			updated, texts, err = s.writeTextEdit(ctx, tx, a, doc, input, b, c.Text)
		} else {
			updated, err = s.writeLayoutBatch(ctx, tx, a, doc, input, c)
		}
		if err != nil {
			return err
		}
		if err = appendPositionVersion(tx, a, p, row, input, b, c, groups, texts); err != nil {
			return err
		}
		result = application.YjsReceipt{Epoch: row.Epoch, CommitSeq: b.CommitSeq + 1, ContentRevision: b.Revision + 1, GraphHash: c.GraphHash, UpdateID: input.UpdateID, PayloadHash: input.PayloadHash, Status: application.YjsReceiptStatusAccepted, Effect: "VISIBLE_CHANGE", Update: input.Update}
		// Moves never include text bodies. Fits and text edits return the
		// standard node projection for just the locked rows.
		if len(c.Moves) != 0 {
			updated.Nodes = nil
		}
		updated.Edges = []domain.Edge{}
		delta := &application.YjsProjectionDelta{BaseHash: b.GraphHash, FromRevision: b.Revision, Document: application.Snapshot(updated), Positions: c.Moves}
		installed = true
		return storeYjsReceipt(tx, a, id, input, result, delta)
	})
	return result, installed && err == nil, err
}

func (s *Store) writeLayoutBatch(ctx context.Context, tx *gorm.DB, a identity.Principal, doc domain.Document, input application.YjsUpdate, c application.PositionCandidate) (domain.Document, error) {
	ops, out, err := applyLayoutBatch(doc, c)
	if err != nil {
		return doc, application.ErrYjsContention
	}
	// The immutable anchor retains the rest of the graph. No reference
	// outside the locked nodes is republished by a placement patch.
	refs, err := projectionRetainedMedia(doc)
	if err != nil {
		return doc, err
	}
	if s.independent {
		if err = FenceAssetReferences(tx, refs); err != nil {
			return doc, err
		}
	}
	updated := out.Document
	updated.Revision++
	updated.OperationVersion = application.OperationVersion
	if err = writePositions(tx, updated, len(c.Sizes) != 0); err != nil {
		return doc, err
	}
	out.Document = updated
	plan := application.YjsProjection{Operations: ops, Outcome: out}
	if _, err = s.recordProjection(ctx, tx, a, doc, input, plan, refs); err != nil {
		if projectionBusinessCode(err) != "" {
			return doc, application.ErrYjsContention
		}
		return doc, err
	}
	return updated, nil
}

func applyLayoutBatch(doc domain.Document, c application.PositionCandidate) ([]domain.Operation, domain.OperationOutcome, error) {
	if len(c.Sizes) != 0 {
		return domain.ApplyMediaSizes(doc, c.Sizes)
	}
	return domain.ApplyPositions(doc, c.Moves)
}

// The caller already holds the document and affected node locks. Advance
// the revision only if every expected row was updated. A short write rolls
// back the entire transaction, including any rows that still matched.
// PostgreSQL-only data-modifying CTE with UPDATE ... FROM (VALUES ...) cannot be expressed with GORM query builders.
func writePositions(tx *gorm.DB, updated domain.Document, sizes bool) error {
	count := len(updated.Nodes)
	columns, limit := "x=p.a,y=p.b", domain.MaxPositionChanges
	if sizes {
		columns, limit = "width=p.a,height=p.b", domain.MaxMediaSizeChanges
	}
	if count == 0 || count > limit {
		return application.ErrYjsContention
	}
	args := make([]any, 0, 3*count+4)
	for _, n := range updated.Nodes {
		if sizes {
			args = append(args, n.ID, n.Width, n.Height)
		} else {
			args = append(args, n.ID, n.X, n.Y)
		}
	}
	args = append(args, updated.ID, updated.Revision, updated.ID, count)
	rows := strings.TrimSuffix(strings.Repeat("(?::uuid,?::float8,?::float8),", count), ",")
	write := tx.Exec(`WITH moved AS (
 UPDATE canvas.node n SET `+columns+`,update_time=now()
 FROM (VALUES `+rows+`) AS p(id,a,b)
 WHERE n.id=p.id AND n.document_id IS NOT DISTINCT FROM ?::uuid
   AND n.parent_id IS NULL AND n.last_operation_id IS NULL AND NOT n.is_delete
 RETURNING n.id
)
UPDATE canvas.document SET revision=?,operation_version=1,update_time=now()
WHERE id=? AND (SELECT count(*) FROM moved)=?`, args...)
	if write.Error != nil {
		return write.Error
	}
	if write.RowsAffected != 1 {
		return application.ErrYjsContention
	}
	return nil
}

func appendPositionVersion(tx *gorm.DB, a identity.Principal, project uuid.UUID, row yjsRow, input application.YjsUpdate, b application.PositionBase, c application.PositionCandidate, groups *application.YjsConflictGroups, texts []textVersion) error {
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
	v := positionVersion{BaseRevision: b.Anchor.Revision, Moves: c.Moves, Sizes: c.Sizes, Texts: texts, Folded: b.Checkpoint()}
	if v.Folded {
		v, err = positionChanges(tx, id, b.Epoch, b.Anchor.Revision, b.Revision, &v)
		if err != nil {
			return err
		}
	}
	patch, err := json.Marshal(v)
	if err != nil {
		return err
	}
	versionID, err := uuid.NewV7()
	if err != nil {
		return err
	}
	return tx.Create(&collabVersionRow{
		ID:           versionID,
		DocumentID:   id,
		Epoch:        row.Epoch,
		Revision:     revision,
		DocumentJSON: platformdb.JSONB(patch),
		ActorID:      a.ID,
		Reason:       "accepted",
		WriterTerm:   row.WriterTerm,
		CommitSeq:    row.CommitSeq + 1,
		StateID:      c.NextID,
		GraphHash:    c.GraphHash,
	}).Error
}

// Node IDs are globally unique. Keep document ownership as an exact filter
// here and in writePositions. Before ANALYZE sees a new document, an index
// condition on document_id alone can scan all its nodes for a single ID.
func loadPositionNodes(tx *gorm.DB, doc *domain.Document, ids []uuid.UUID, lock bool) error {
	q := tx.Table("canvas.node").
		Select("id, title, node_type, node_action, ref_type, ref_id, config, x, y, width, height, parent_id, z_index, last_operation_id, COALESCE(input_revision, 0) AS input_revision, content_version").
		Where("document_id IS NOT DISTINCT FROM ?::uuid AND NOT is_delete AND id IN ?", doc.ID, ids).
		Order("id")
	if lock {
		q = q.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	var nodes []nodeRow
	if err := q.Scan(&nodes).Error; err != nil {
		return err
	}
	return appendNodes(doc, nodes)
}
