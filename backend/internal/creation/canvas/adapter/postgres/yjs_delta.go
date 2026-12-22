package postgres

import (
	"context"
	"encoding/json"
	"reflect"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

const (
	maxYjsDeltas     = 64
	maxYjsDeltaBytes = 1 << 20
)

// ReadYjsDeltas returns only the authorized range for the observed head.
// Missing pre-upgrade receipts, incompatible revisions and oversized batches
// intentionally use the existing snapshot path.
func (s *Store) ReadYjsDeltas(ctx context.Context, a identity.Principal, id uuid.UUID, span application.YjsDeltaRange) ([]application.YjsDelta, error) {
	if !validDeltaRange(span) {
		return nil, nil
	}
	var deltas []application.YjsDelta
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		project, err := documentProject(tx, id)
		if err != nil {
			return err
		}
		writable, err := s.readAuthority(tx, a, project)
		if err != nil {
			return err
		}
		span.Head.Writable = writable
		deltas, err = readYjsDeltas(tx, a.ID, project, id, span)
		return err
	})
	return deltas, err
}

func validDeltaRange(span application.YjsDeltaRange) bool {
	head := span.Head
	return span.Epoch != uuid.Nil && head.Epoch == span.Epoch && span.FromSeq >= 0 &&
		head.CommitSeq > span.FromSeq && head.CommitSeq-span.FromSeq <= maxYjsDeltas
}

// Called only with a validated range and the current transaction's permissions.
func readYjsDeltas(tx *gorm.DB, actor, project, id uuid.UUID, span application.YjsDeltaRange) ([]application.YjsDelta, error) {
	epoch, seq, revision, head := span.Epoch, span.FromSeq, span.FromRevision, span.Head
	var rows []struct {
		OwnUpdateID     *uuid.UUID
		CommitSeq       application.Revision
		ContentRevision application.Revision
		GraphHash       string
		UpdateBytes     []byte
		Projection      []byte
	}
	// Resolve the unique receipt for each update in the bounded range.
	// A generic join plan can walk all receipts in the epoch even for a
	// single move. The lateral lookup uses all five primary key columns.
	if err := tx.Raw(`
WITH batch AS MATERIALIZED (
	SELECT CASE WHEN u.actor_id=? AND u.session_id=? THEN u.update_id END AS own_update_id,
	       u.commit_seq,u.content_revision,u.update_bytes,r.response_body->>'graphHash' AS graph_hash,
	       (r.response_body->'projection_delta')::text AS projection
	FROM canvas.collab_update u
	JOIN LATERAL (
		SELECT response_body FROM canvas.collab_receipt
		WHERE document_id=u.document_id AND epoch=u.epoch AND actor_id=u.actor_id
		  AND session_id=u.session_id AND update_id=u.update_id
		LIMIT 1
	) r ON true
	JOIN canvas.collab_document d ON d.document_id=u.document_id AND d.epoch=u.epoch
	JOIN canvas.document c ON c.id=u.document_id AND c.project_id=? AND NOT c.is_delete
	WHERE u.document_id=? AND u.epoch=? AND u.commit_seq>? AND u.commit_seq<=?
)
SELECT * FROM batch
WHERE (SELECT sum(octet_length(update_bytes)*2+octet_length(projection)) FROM batch)<=?
ORDER BY commit_seq`, actor, span.SessionID, project, id, epoch, seq, head.CommitSeq, maxYjsDeltaBytes).Scan(&rows).Error; err != nil {
		return nil, err
	}
	if len(rows) != int(head.CommitSeq-seq) {
		return nil, nil
	}
	batch := make([]application.YjsDelta, 0, len(rows))
	for _, row := range rows {
		var projection application.YjsProjectionDelta
		if row.CommitSeq != seq+1 || len(row.UpdateBytes) == 0 || row.GraphHash == "" ||
			json.Unmarshal(row.Projection, &projection) != nil || projection.FromRevision != revision ||
			projection.Document.ID != id || projection.Document.ProjectID != project ||
			projection.Document.Revision != row.ContentRevision {
			return nil, nil
		}
		projection.Document.Permissions = application.Permissions{Read: true, Write: head.Writable && projection.Document.ReadOnlyReason == nil}
		batch = append(batch, application.YjsDelta{OwnUpdateID: row.OwnUpdateID, CommitSeq: row.CommitSeq, GraphHash: row.GraphHash, Update: row.UpdateBytes, YjsProjectionDelta: projection})
		seq, revision = row.CommitSeq, row.ContentRevision
	}
	if revision != head.Revision {
		return nil, nil
	}
	if !span.Positions {
		return expandPositionDeltas(tx, id, head, batch)
	}
	return batch, nil
}

func yjsProjectionDelta(before, after domain.Document) *application.YjsProjectionDelta {
	nodes, removedNodes := changedYjsEntities(before.Nodes, after.Nodes, func(node domain.Node) uuid.UUID { return node.ID })
	edges, removedEdges := changedYjsEntities(before.Edges, after.Edges, func(edge domain.Edge) uuid.UUID { return edge.ID })
	after.Nodes, after.Edges = nodes, edges
	return &application.YjsProjectionDelta{
		FromRevision: application.Revision(before.Revision),
		Document:     application.Snapshot(after),
		RemovedNodes: removedNodes,
		RemovedEdges: removedEdges,
	}
}

func changedYjsEntities[T any](before, after []T, id func(T) uuid.UUID) ([]T, []uuid.UUID) {
	previous := make(map[uuid.UUID]T, len(before))
	for _, entity := range before {
		previous[id(entity)] = entity
	}
	changed := make([]T, 0)
	for _, entity := range after {
		key := id(entity)
		if old, ok := previous[key]; !ok || !reflect.DeepEqual(old, entity) {
			changed = append(changed, entity)
		}
		delete(previous, key)
	}
	var removed []uuid.UUID
	for _, entity := range before {
		key := id(entity)
		if _, ok := previous[key]; ok {
			removed = append(removed, key)
		}
	}
	return changed, removed
}

// Clients predating yjs_positions need a complete changed node. Only expand
// pure moves against the same head. Mixed histories or races use the usual
// authorized snapshot fallback rather than borrowing newer content.
func expandPositionDeltas(tx *gorm.DB, id uuid.UUID, head application.YjsHead, batch []application.YjsDelta) ([]application.YjsDelta, error) {
	var ids []uuid.UUID
	pure := true
	for _, delta := range batch {
		if len(delta.Positions) == 0 {
			pure = false
		}
		for _, m := range delta.Positions {
			ids = append(ids, m.ID)
		}
	}
	if len(ids) == 0 {
		return batch, nil
	}
	if !pure {
		return nil, nil
	}
	doc := domain.Document{ID: id, SchemaVersion: application.SchemaVersion}
	if err := loadPositionNodes(tx, &doc, ids, false); err != nil {
		return nil, err
	}
	row, err := loadYjsRow(tx, id, false)
	if err != nil {
		return nil, err
	}
	if row.Epoch != head.Epoch || row.CommitSeq != int64(head.CommitSeq) {
		return nil, nil
	}
	nodes := make(map[uuid.UUID]application.NodeDTO, len(doc.Nodes))
	for _, n := range application.Snapshot(doc).Nodes {
		nodes[n.ID] = n
	}
	budget := maxYjsDeltaBytes
	for i := range batch {
		d := &batch[i]
		for _, m := range d.Positions {
			n, ok := nodes[m.ID]
			if !ok {
				return nil, nil
			}
			n.X, n.Y = m.After.X, m.After.Y
			d.Document.Nodes = append(d.Document.Nodes, n)
		}
		d.Positions = nil
		data, err := json.Marshal(d)
		if err != nil {
			return nil, err
		}
		budget -= len(data)
		if budget < 0 {
			return nil, nil
		}
	}
	return batch, nil
}
