package postgres

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

// A non-terminating varuint is not a valid Yjs V1 header. An older reader
// must never mistake a reference to an immutable checkpoint for a full state.
const positionPrefix = "\xff\xff\xff\xff\xff\xff\xff\xff\xff\xffGLP1"

type positionVersion struct {
	BaseRevision application.Revision    `json:"position_base_revision"`
	Moves        []domain.PositionChange `json:"moves"`
	Folded       bool                    `json:"folded,omitempty"`
}

type positionMarker struct {
	application.PositionAnchor
	Folded     []byte `json:"folded,omitempty"`
	FoldedHash string `json:"foldedHash,omitempty"`
}

func (m positionMarker) encode() ([]byte, error) {
	body, err := json.Marshal(m)
	return append([]byte(positionPrefix), body...), err
}

func validAnchor(anchor application.PositionAnchor, seq, revision application.Revision) bool {
	return anchor.CheckpointID != uuid.Nil && anchor.CommitSeq >= 0 && anchor.CommitSeq <= seq &&
		anchor.Revision > 0 && anchor.Revision <= revision && seq-anchor.CommitSeq == revision-anchor.Revision
}

func positionDigest(data []byte) string {
	h := sha256.Sum256(data)
	return hex.EncodeToString(h[:])
}

func checkpointBytes(tx *gorm.DB, state *application.YjsState, seq, rev application.Revision) (uuid.UUID, []byte, error) {
	var row struct {
		ID    uuid.UUID
		State []byte
	}
	r := tx.Raw(`SELECT c.id,c.state FROM canvas.collab_version v JOIN canvas.collab_checkpoint c ON c.document_id=v.document_id AND c.id=v.state_id
 WHERE v.document_id=? AND v.epoch=? AND v.revision=? AND v.commit_seq=?`, state.DocumentID, state.Epoch, rev, seq).Scan(&row)
	if r.Error != nil {
		return uuid.Nil, nil, r.Error
	}
	if r.RowsAffected != 1 || len(row.State) == 0 {
		return uuid.Nil, nil, fmt.Errorf("missing position checkpoint")
	}
	return row.ID, row.State, nil
}

// Reopen from one full checkpoint, at most one cumulative binary delta and
// the remaining contiguous updates. The runtime verifies the final graph hash.
func readPositionTail(tx *gorm.DB, state *application.YjsState) error {
	if !bytes.HasPrefix(state.State, []byte(positionPrefix)) {
		return nil
	}
	var marker positionMarker
	if decodeReferenceJSON(state.State[len(positionPrefix):], &marker) != nil || state.CommitSeq < 1 ||
		!validAnchor(marker.PositionAnchor, state.CommitSeq-1, state.Document.Revision-1) {
		return fmt.Errorf("invalid position checkpoint")
	}
	a := marker.PositionAnchor
	id, full, err := checkpointBytes(tx, state, a.CommitSeq, a.Revision)
	if err != nil {
		return err
	}
	if id != a.CheckpointID || bytes.HasPrefix(full, []byte(positionPrefix)) {
		return fmt.Errorf("invalid position anchor")
	}
	offset := state.CommitSeq - a.CommitSeq
	since := offset - offset%application.MaxPositionTail
	if since > 0 {
		if since != offset {
			_, summary, e := checkpointBytes(tx, state, a.CommitSeq+since, a.Revision+since)
			if e != nil {
				return e
			}
			if !bytes.HasPrefix(summary, []byte(positionPrefix)) {
				return fmt.Errorf("missing cumulative position delta")
			}
			marker = positionMarker{}
			if decodeReferenceJSON(summary[len(positionPrefix):], &marker) != nil {
				return fmt.Errorf("invalid cumulative position delta")
			}
		}
		if marker.PositionAnchor != a || len(marker.Folded) == 0 || len(marker.Folded) > application.MaxFoldedPositionBytes || positionDigest(marker.Folded) != marker.FoldedHash {
			return fmt.Errorf("invalid position delta binding")
		}
		state.PositionTail = append(state.PositionTail, marker.Folded)
	}
	var tail []struct {
		CommitSeq, ContentRevision application.Revision
		UpdateBytes                []byte
		PayloadHash                string
	}
	if err := tx.Raw(`SELECT commit_seq,content_revision,update_bytes,payload_hash FROM canvas.collab_update WHERE document_id=? AND epoch=? AND commit_seq>? AND commit_seq<=? AND octet_length(update_bytes)<=? ORDER BY commit_seq`, state.DocumentID, state.Epoch, a.CommitSeq+since, state.CommitSeq, application.MaxPositionBytes).Scan(&tail).Error; err != nil {
		return err
	}
	if len(tail) != int(offset-since) {
		return fmt.Errorf("incomplete position checkpoint")
	}
	for i, item := range tail {
		n := since + application.Revision(i+1)
		if item.CommitSeq != a.CommitSeq+n || item.ContentRevision != a.Revision+n || len(item.UpdateBytes) == 0 || positionDigest(item.UpdateBytes) != item.PayloadHash {
			return fmt.Errorf("invalid position sequence")
		}
		state.PositionTail = append(state.PositionTail, item.UpdateBytes)
	}
	state.State = full
	state.PositionAnchor = a
	return nil
}

// Collapse at most one window of immutable position patches. Each changed
// node retains the original preimage and its last accepted destination.
func positionChanges(tx *gorm.DB, id, epoch uuid.UUID, base, through application.Revision, extra []domain.PositionChange) ([]domain.PositionChange, error) {
	unavailable := &domain.OperationError{Code: "version_unavailable"}
	if base < 1 || through <= base {
		return nil, unavailable
	}
	first := through - (through-base)%application.MaxPositionTail
	if first == base {
		first++
	}
	var rows []struct {
		Revision     application.Revision
		DocumentJSON []byte
	}
	if err := tx.Raw(`SELECT revision,document_json FROM canvas.collab_version WHERE document_id=? AND epoch=? AND revision BETWEEN ? AND ? ORDER BY revision`, id, epoch, first, through).Scan(&rows).Error; err != nil {
		return nil, err
	}
	if len(rows) != int(through-first)+1 {
		return nil, unavailable
	}
	indices := make(map[uuid.UUID]int)
	var moves []domain.PositionChange
	merge := func(changes []domain.PositionChange) error {
		for _, m := range changes {
			if m.ID == uuid.Nil {
				return unavailable
			}
			if i, ok := indices[m.ID]; ok {
				if moves[i].After != m.Before {
					return unavailable
				}
				moves[i].After = m.After
			} else {
				indices[m.ID] = len(moves)
				moves = append(moves, m)
			}
		}
		return nil
	}
	for i, r := range rows {
		var v positionVersion
		folded := (r.Revision-base)%application.MaxPositionTail == 0
		if r.Revision != first+application.Revision(i) || decodeReferenceJSON(r.DocumentJSON, &v) != nil || v.BaseRevision != base || v.Folded != folded || len(v.Moves) == 0 || (!folded && len(v.Moves) > 32) || merge(v.Moves) != nil {
			return nil, unavailable
		}
	}
	if err := merge(extra); err != nil {
		return nil, err
	}
	return moves, nil
}

func positionHistory(tx *gorm.DB, id, epoch uuid.UUID, revision application.Revision, body []byte) (domain.Document, error) {
	var patch positionVersion
	unavailable := &domain.OperationError{Code: "version_unavailable"}
	if decodeReferenceJSON(body, &patch) != nil {
		return domain.Document{}, unavailable
	}
	moves, err := positionChanges(tx, id, epoch, patch.BaseRevision, revision, nil)
	if err != nil {
		return domain.Document{}, err
	}
	var row struct{ DocumentJSON []byte }
	if err := tx.Raw(`SELECT document_json FROM canvas.collab_version WHERE document_id=? AND epoch=? AND revision=?`, id, epoch, patch.BaseRevision).Scan(&row).Error; err != nil {
		return domain.Document{}, err
	}
	var doc domain.Document
	if json.Unmarshal(row.DocumentJSON, &doc) != nil || doc.ID != id || doc.Revision != int64(patch.BaseRevision) {
		return domain.Document{}, unavailable
	}
	nodes := make(map[uuid.UUID]*domain.Node, len(doc.Nodes))
	for i := range doc.Nodes {
		nodes[doc.Nodes[i].ID] = &doc.Nodes[i]
	}
	for _, m := range moves {
		n := nodes[m.ID]
		if n == nil || n.ParentID != nil || n.X != m.Before.X || n.Y != m.Before.Y {
			return domain.Document{}, unavailable
		}
		n.X, n.Y = m.After.X, m.After.Y
	}
	if !domain.ValidLayout(doc) {
		return domain.Document{}, unavailable
	}
	doc.Revision = int64(revision)
	doc.OperationVersion = application.OperationVersion
	return doc, nil
}
