package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"reflect"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type collabCheckpointRow struct {
	ID         uuid.UUID `gorm:"column:id"`
	DocumentID uuid.UUID `gorm:"column:document_id"`
	State      []byte    `gorm:"column:state"`
}

func (collabCheckpointRow) TableName() string { return "canvas.collab_checkpoint" }

type collabDocumentRow struct {
	DocumentID      uuid.UUID `gorm:"column:document_id"`
	Epoch           uuid.UUID `gorm:"column:epoch"`
	WriterTerm      int64     `gorm:"column:writer_term"`
	CommitSeq       int64     `gorm:"column:commit_seq"`
	GuardSince      int64     `gorm:"column:guard_since"`
	ContentRevision int64     `gorm:"column:content_revision"`
	StateID         uuid.UUID `gorm:"column:state_id"`
	GraphHash       string    `gorm:"column:graph_hash"`
}

func (collabDocumentRow) TableName() string { return "canvas.collab_document" }

type collabReceiptRow struct {
	DocumentID   uuid.UUID        `gorm:"column:document_id"`
	Epoch        uuid.UUID        `gorm:"column:epoch"`
	ActorID      uuid.UUID        `gorm:"column:actor_id"`
	SessionID    uuid.UUID        `gorm:"column:session_id"`
	UpdateID     uuid.UUID        `gorm:"column:update_id"`
	RequestHash  string           `gorm:"column:request_hash"`
	ResponseBody platformdb.JSONB `gorm:"column:response_body"`
}

func (collabReceiptRow) TableName() string { return "canvas.collab_receipt" }

type collabUpdateRow struct {
	DocumentID      uuid.UUID `gorm:"column:document_id"`
	Epoch           uuid.UUID `gorm:"column:epoch"`
	CommitSeq       int64     `gorm:"column:commit_seq"`
	ContentRevision int64     `gorm:"column:content_revision"`
	ActorID         uuid.UUID `gorm:"column:actor_id"`
	SessionID       uuid.UUID `gorm:"column:session_id"`
	UpdateID        uuid.UUID `gorm:"column:update_id"`
	PayloadHash     string    `gorm:"column:payload_hash"`
	UpdateBytes     []byte    `gorm:"column:update_bytes"`
}

func (collabUpdateRow) TableName() string { return "canvas.collab_update" }

type collabVersionRow struct {
	ID           uuid.UUID        `gorm:"column:id"`
	DocumentID   uuid.UUID        `gorm:"column:document_id"`
	Epoch        uuid.UUID        `gorm:"column:epoch"`
	Revision     int64            `gorm:"column:revision"`
	DocumentJSON platformdb.JSONB `gorm:"column:document_json"`
	ActorID      uuid.UUID        `gorm:"column:actor_id"`
	Reason       string           `gorm:"column:reason"`
	WriterTerm   int64            `gorm:"column:writer_term"`
	CommitSeq    int64            `gorm:"column:commit_seq"`
	StateID      uuid.UUID        `gorm:"column:state_id"`
	GraphHash    string           `gorm:"column:graph_hash"`
}

func (collabVersionRow) TableName() string { return "canvas.collab_version" }

// setYjsDocumentID uses PostgreSQL-only transaction-local set_config that cannot be expressed with GORM query builders.
func setYjsDocumentID(tx *gorm.DB, id uuid.UUID) error {
	return tx.Exec(`SELECT set_config('glowloom.yjs_document_id', ?, true)`, id.String()).Error
}

// setYjsConflictDocumentID uses PostgreSQL-only transaction-local set_config that cannot be expressed with GORM query builders.
func setYjsConflictDocumentID(tx *gorm.DB, id uuid.UUID) error {
	return tx.Exec(`SELECT set_config('glowloom.yjs_conflict_document_id', ?, true)`, id.String()).Error
}

type yjsRow struct {
	DocumentID      uuid.UUID
	Epoch           uuid.UUID
	WriterTerm      int64
	CommitSeq       int64
	ContentRevision int64
	StateID         uuid.UUID
	State           []byte
	GraphHash       string
	GuardSince      *int64
}

func loadYjsRow(tx *gorm.DB, id uuid.UUID, includeState bool) (yjsRow, error) {
	var row yjsRow
	var err error
	if includeState {
		err = tx.Table("canvas.collab_document AS d").
			Select("d.document_id, d.epoch, d.writer_term, d.commit_seq, d.content_revision, d.state_id, c.state, d.graph_hash, d.guard_since").
			Joins("JOIN canvas.collab_checkpoint AS c ON c.document_id = d.document_id AND c.id = d.state_id").
			Where("d.document_id = ?", id).
			Scan(&row).Error
	} else {
		err = tx.Table("canvas.collab_document").
			Select("document_id, epoch, writer_term, commit_seq, content_revision, state_id, graph_hash, guard_since").
			Where("document_id = ?", id).
			Scan(&row).Error
	}
	return row, err
}
func yjsHash(input application.YjsUpdate) string {
	body, _ := json.Marshal(input)
	return requestHash("yjs/v1", body)
}
func yjsReceipt(tx *gorm.DB, a identity.Principal, id uuid.UUID, input application.YjsUpdate) (*application.YjsReceipt, error) {
	var row struct {
		RequestHash  string
		ResponseBody []byte
	}
	result := tx.Table("canvas.collab_receipt").
		Select("request_hash, response_body - 'projection_delta' AS response_body").
		Where("document_id = ? AND epoch = ? AND actor_id = ? AND session_id = ? AND update_id = ?",
			id, input.Epoch, a.ID, input.SessionID, input.UpdateID).
		Scan(&row)
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected == 0 {
		return nil, nil
	}
	if row.RequestHash != yjsHash(input) {
		return nil, application.ErrIdempotencyConflict
	}
	var receipt application.YjsReceipt
	if err := json.Unmarshal(row.ResponseBody, &receipt); err != nil {
		return nil, err
	}
	return &receipt, nil
}
func storeYjsReceipt(tx *gorm.DB, a identity.Principal, id uuid.UUID, input application.YjsUpdate, result application.YjsReceipt, delta *application.YjsProjectionDelta) error {
	var patch json.RawMessage
	if delta != nil {
		encoded, err := json.Marshal(delta)
		if err != nil {
			return err
		}
		if len(encoded)+2*len(result.Update) <= maxYjsDeltaBytes {
			patch = encoded
		}
	}
	body, err := json.Marshal(struct {
		application.YjsReceipt
		Delta json.RawMessage `json:"projection_delta,omitempty"`
	}{YjsReceipt: result, Delta: patch})
	if err != nil {
		return err
	}
	return tx.Create(&collabReceiptRow{
		DocumentID:   id,
		Epoch:        input.Epoch,
		ActorID:      a.ID,
		SessionID:    input.SessionID,
		UpdateID:     input.UpdateID,
		RequestHash:  yjsHash(input),
		ResponseBody: platformdb.JSONB(body),
	}).Error
}

// ReadYjsHead rechecks authority and compares scalar revisions without locking the document.
func (s *Store) ReadYjsHead(ctx context.Context, a identity.Principal, id uuid.UUID) (application.YjsHead, error) {
	head, _, err := s.ReadYjsChanges(ctx, a, id, application.YjsDeltaRange{})
	return head, err
}

// ReadYjsChanges holds the same authority fence through both queries. The
// delta SELECT is bounded by the observed head even if a newer commit races.
func (s *Store) ReadYjsChanges(ctx context.Context, a identity.Principal, id uuid.UUID, cursor application.YjsDeltaRange) (application.YjsHead, []application.YjsDelta, error) {
	var deltas []application.YjsDelta
	var head application.YjsHead
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		project, err := documentProject(tx, id)
		if err != nil {
			return err
		}
		writable, err := s.readAuthority(tx, a, project)
		if err != nil {
			return err
		}
		result := tx.Table("canvas.document AS d").
			Select("c.epoch, c.commit_seq, d.revision").
			Joins("LEFT JOIN canvas.collab_document AS c ON c.document_id = d.id").
			Where("d.id = ? AND d.project_id = ? AND NOT d.is_delete", id, project).
			Scan(&head)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return application.ErrNotFound
		}
		head.Writable = writable
		cursor.Head = head
		if validDeltaRange(cursor) {
			deltas, err = readYjsDeltas(tx, project, id, cursor)
		}
		return err
	})
	return head, deltas, err
}

// LoadYjs serializes the graph read with accepted binary state; permissions are current.
func (s *Store) LoadYjs(ctx context.Context, a identity.Principal, id uuid.UUID) (application.YjsState, error) {
	var result application.YjsState
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		p, err := documentProject(tx, id)
		if err != nil {
			return err
		}
		write, err := s.readAuthority(tx, a, p)
		if err != nil {
			return err
		}
		doc, err := load(tx, id, true)
		if err != nil {
			return err
		}
		doc.Writable = write && doc.ReadOnlyReason == ""
		row, err := loadYjsRow(tx, id, true)
		if err != nil {
			return err
		}
		if len(row.State) > 0 && row.ContentRevision != doc.Revision {
			return fmt.Errorf("collaboration projection drift")
		}
		var deleted []nodeRow
		if err := tx.Table("canvas.node").
			Select("id, title, node_type, node_action, ref_type, ref_id, config, x, y, width, height, parent_id, z_index, last_operation_id, COALESCE(input_revision, 0) AS input_revision, content_version").
			Where("document_id = ? AND is_delete", id).
			Order("update_time DESC").
			Limit(128).
			Scan(&deleted).Error; err != nil {
			return err
		}
		tombstones := domain.Document{}
		for _, r := range deleted {
			n := domain.Node{ID: r.ID, ContentVersion: r.ContentVersion, InputRevision: r.InputRevision, Title: r.Title, NodeType: r.NodeType, NodeAction: r.NodeAction, X: r.X, Y: r.Y, Width: r.Width, Height: r.Height, RefType: r.RefType, RefID: r.RefID, ParentID: r.ParentID, LastOperationID: r.LastOperationID, ZIndex: r.ZIndex}
			if err := json.Unmarshal(r.Config, &n.Config); err != nil {
				return err
			}
			tombstones.Nodes = append(tombstones.Nodes, n)
		}
		result = application.YjsState{CheckpointID: row.StateID, CommandDocument: doc, RestorationNodes: application.Snapshot(tombstones).Nodes, YjsBinding: application.YjsBinding{DocumentID: id, Epoch: row.Epoch, WriterTerm: application.Revision(row.WriterTerm), CommitSeq: application.Revision(row.CommitSeq)}, State: row.State, GraphHash: row.GraphHash, Document: application.Snapshot(doc)}
		return readPositionTail(tx, &result)
	})
	return result, err
}

// InitializeYjs stores the lossless conversion under the document write lock.
func (s *Store) InitializeYjs(ctx context.Context, a identity.Principal, base application.YjsState, candidate application.YjsCandidate) (application.YjsState, error) {
	var result application.YjsState
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		id := base.DocumentID
		p, err := documentProject(tx, id)
		if err != nil {
			return err
		}
		if err = s.authorize(tx, a, p, true); err != nil {
			return err
		}
		doc, err := load(tx, id, true)
		if err != nil {
			return err
		}
		row, err := loadYjsRow(tx, id, false)
		if err != nil {
			return err
		}
		if row.DocumentID != uuid.Nil || application.Revision(doc.Revision) != base.Document.Revision {
			return application.ErrYjsContention
		}
		ops, err := application.YjsProjectionOperations(doc, candidate.Projection)
		if err != nil || len(ops) > 0 || candidate.Projection.Name != doc.Name {
			return fmt.Errorf("initial collaboration projection differs from source")
		}
		stateID := uuid.New()
		if err := tx.Create(&collabCheckpointRow{
			ID:         stateID,
			DocumentID: id,
			State:      candidate.State,
		}).Error; err != nil {
			return err
		}
		if err := tx.Create(&collabDocumentRow{
			DocumentID:      id,
			Epoch:           base.Epoch,
			WriterTerm:      int64(base.WriterTerm),
			CommitSeq:       0,
			GuardSince:      0,
			ContentRevision: doc.Revision,
			StateID:         stateID,
			GraphHash:       candidate.GraphHash,
		}).Error; err != nil {
			return err
		}
		if err := recordYjsVersion(tx, doc, base.Epoch, a.ID, "migration"); err != nil {
			return err
		}
		result = base
		result.CheckpointID = stateID
		result.State = candidate.State
		result.GraphHash = candidate.GraphHash
		return nil
	})
	return result, err
}

// ResolveYjs checks current access before returning a durable original outcome.
func (s *Store) ResolveYjs(ctx context.Context, a identity.Principal, id uuid.UUID, input application.YjsUpdate) (*application.YjsReceipt, error) {
	var result *application.YjsReceipt
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		p, err := documentProject(tx, id)
		if err != nil {
			return err
		}
		if err = s.authorize(tx, a, p, false); err != nil {
			return err
		}
		result, err = yjsReceipt(tx, a, id, input)
		return err
	})
	return result, err
}

// CommitYjs reuses the domain editing validator inside the same outer transaction.
// No accepted state, receipt, operation log or Outbox is visible before this commits.
func (s *Store) CommitYjs(ctx context.Context, a identity.Principal, base application.YjsState, input application.YjsUpdate, candidate *application.YjsCandidate, rejection string) (application.YjsReceipt, error) {
	var result application.YjsReceipt
	var committed domain.Document
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		id := base.DocumentID
		p, err := documentProject(tx, id)
		if err != nil {
			return err
		}
		if err = s.authorize(tx, a, p, true); err != nil {
			return err
		}
		doc, err := load(tx, id, true)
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
		if row.Epoch != base.Epoch || row.WriterTerm != int64(base.WriterTerm) || row.CommitSeq != int64(base.CommitSeq) || doc.Revision != int64(base.Document.Revision) || row.ContentRevision != doc.Revision {
			return application.ErrYjsContention
		}
		reject := func(code string) error {
			result = application.YjsReceipt{Epoch: input.Epoch, UpdateID: input.UpdateID, PayloadHash: input.PayloadHash, Status: application.YjsReceiptStatusRejected, Code: code, CommitSeq: base.CommitSeq, ContentRevision: application.Revision(doc.Revision), GraphHash: row.GraphHash}
			return storeYjsReceipt(tx, a, id, input, result, nil)
		}
		if rejection != "" {
			return reject(rejection)
		}
		if candidate == nil {
			return fmt.Errorf("missing collaboration candidate")
		}
		if doc.ReadOnlyReason != "" {
			return domain.ErrGraphReadOnly
		}
		if code, err := checkYjsFieldVersions(tx, a.ID, row, input, candidate.ConflictGroups); err != nil {
			return err
		} else if code != "" {
			return reject(code)
		}
		if candidate.Projection.Name != doc.Name {
			presentation, err := s.presentation(tx, a, doc.ProjectID)
			if err != nil {
				return err
			}
			if presentation.MainCanvasID == id {
				return reject("MAIN_CANVAS_MANAGED_BY_PROJECT")
			}
		}
		var plan application.YjsProjection
		restore := candidate.Transition != nil
		if restore {
			plan, err = yjsRestoration(tx, a.ID, doc, row, candidate)
		} else {
			plan, err = application.EvaluateYjsProjection(doc, candidate.Projection)
		}
		if err != nil {
			code := projectionBusinessCode(err)
			if code == "" {
				code = "INVALID_PROJECTION"
			}
			return reject(code)
		}
		if row.CommitSeq == math.MaxInt64 {
			return reject("COMMIT_SEQUENCE_LIMIT")
		}
		if candidate.Effect != "NO_CHANGE" && candidate.Effect != "CAUSAL_CHANGE" && candidate.Effect != "VISIBLE_CHANGE" {
			return fmt.Errorf("invalid candidate effect")
		}
		if candidate.Effect == "NO_CHANGE" && (!reflect.DeepEqual(candidate.State, base.State) || len(plan.Operations) > 0 || candidate.Projection.Name != doc.Name) {
			return fmt.Errorf("inconsistent no-change candidate")
		}
		if err := recordYjsVersion(tx, doc, row.Epoch, a.ID, "accepted"); err != nil {
			return err
		}
		revision := doc.Revision
		if len(plan.Operations) > 0 {
			if err := tx.SavePoint("yjs_projection").Error; err != nil {
				return err
			}
			if err := setYjsDocumentID(tx, id); err != nil {
				return err
			}
			revision, err = s.persistYjsProjection(ctx, tx, a, doc, input, plan, restore)
			if err != nil {
				if code := projectionBusinessCode(err); code != "" {
					if rollback := tx.RollbackTo("yjs_projection").Error; rollback != nil {
						return rollback
					}
					return reject(code)
				}
				return err
			}
		}
		if candidate.Projection.Name != doc.Name {
			if err := setYjsDocumentID(tx, id); err != nil {
				return err
			}
			nested := *s
			nested.db = tx
			key := uuid.NewSHA1(input.UpdateID, []byte("rename/"+a.ID.String()+input.SessionID.String()+input.Epoch.String())).String()
			renamed, err := application.NewService(&nested).Rename(ctx, a, id, key, application.RenameInput{Name: candidate.Projection.Name, ExpectedRevision: revision})
			if err != nil {
				return err
			}
			revision = renamed.Revision
		}
		seq := row.CommitSeq
		if candidate.Effect != "NO_CHANGE" {
			seq++
			checkpointID := uuid.New()
			if candidate.PositionCheckpointID != nil && *candidate.PositionCheckpointID != uuid.Nil {
				checkpointID = *candidate.PositionCheckpointID
			}
			if err := commitYjsHead(tx, a, row, doc.ProjectID, input, seq, revision, checkpointID, candidate.State, candidate.GraphHash, candidate.AppliedUpdate, candidate.ConflictGroups); err != nil {
				return err
			}
		}
		updated := doc
		if revision != doc.Revision {
			updated, err = load(tx, id, false)
			if err != nil {
				return err
			}
		}
		if err = recordYjsVersion(tx, updated, row.Epoch, a.ID, "accepted"); err != nil {
			return err
		}
		result = application.YjsReceipt{Epoch: input.Epoch, CommitSeq: application.Revision(seq), ContentRevision: application.Revision(revision), GraphHash: candidate.GraphHash, UpdateID: input.UpdateID, PayloadHash: input.PayloadHash, Effect: candidate.Effect, Status: application.YjsReceiptStatusAccepted, Update: candidate.AppliedUpdate}
		var delta *application.YjsProjectionDelta
		if seq != row.CommitSeq {
			delta = yjsProjectionDelta(doc, updated)
			delta.BaseHash = row.GraphHash
			committed = updated
		}
		return storeYjsReceipt(tx, a, id, input, result, delta)
	})
	if err == nil && committed.ID != uuid.Nil {
		result.PreparedLayout = application.CommittedLayout(committed, candidate, result)
	}
	return result, err
}

// commitYjsHead is shared by full candidates and position-only appends. Both
// publish exactly one accepted binary update and the same fenced outbox event.
func commitYjsHead(tx *gorm.DB, a identity.Principal, row yjsRow, project uuid.UUID, input application.YjsUpdate, seq, revision int64, nextID uuid.UUID, state []byte, hash string, applied []byte, groups *application.YjsConflictGroups) error {
	id := row.DocumentID
	if err := setYjsConflictDocumentID(tx, id); err != nil {
		return err
	}
	if err := tx.Create(&collabCheckpointRow{
		ID:         nextID,
		DocumentID: id,
		State:      state,
	}).Error; err != nil {
		return err
	}
	if err := tx.Table("canvas.collab_document").
		Where("document_id = ?", id).
		Updates(map[string]any{
			"commit_seq":       seq,
			"content_revision": revision,
			"state_id":         nextID,
			"graph_hash":       hash,
			"updated_at":       gorm.Expr("clock_timestamp()"),
		}).Error; err != nil {
		return err
	}
	if err := pruneYjsCheckpoint(tx, id, row.StateID); err != nil {
		return err
	}
	if err := tx.Create(&collabUpdateRow{
		DocumentID:      id,
		Epoch:           input.Epoch,
		CommitSeq:       seq,
		ContentRevision: revision,
		ActorID:         a.ID,
		SessionID:       input.SessionID,
		UpdateID:        input.UpdateID,
		PayloadHash:     input.PayloadHash,
		UpdateBytes:     applied,
	}).Error; err != nil {
		return err
	}
	if err := writeYjsFieldVersions(tx, a.ID, id, input, seq, groups); err != nil {
		return err
	}
	if err := collaborationCommitted(tx, a, id, project, input.Epoch, seq, revision); err != nil {
		return err
	}
	return nil
}
