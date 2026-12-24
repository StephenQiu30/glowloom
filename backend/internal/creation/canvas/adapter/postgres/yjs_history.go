package postgres

import (
	"context"
	"encoding/json"
	"math"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type collabControlReceiptRow struct {
	DocumentID   uuid.UUID        `gorm:"column:document_id"`
	ActorID      uuid.UUID        `gorm:"column:actor_id"`
	SessionID    uuid.UUID        `gorm:"column:session_id"`
	CommandID    uuid.UUID        `gorm:"column:command_id"`
	RequestHash  string           `gorm:"column:request_hash"`
	ResponseBody platformdb.JSONB `gorm:"column:response_body"`
}

func (collabControlReceiptRow) TableName() string { return "canvas.collab_control_receipt" }

func recordYjsVersion(tx *gorm.DB, doc domain.Document, epoch, actor uuid.UUID, reason string) error {
	// Existing versions retain their original binary/sequence, including when a
	// later causal-only update has advanced the head without a content revision.
	var hit int
	ex := tx.Table("canvas.collab_version").
		Select("1").
		Where("document_id = ? AND revision = ?", doc.ID, doc.Revision).
		Limit(1).
		Scan(&hit)
	if ex.Error != nil {
		return ex.Error
	}
	if ex.RowsAffected > 0 {
		return nil
	}
	var head struct {
		DocumentID uuid.UUID
		Epoch      uuid.UUID
		WriterTerm int64
		CommitSeq  int64
		StateID    uuid.UUID
		GraphHash  string
	}
	r := tx.Table("canvas.collab_document").
		Select("document_id, epoch, writer_term, commit_seq, state_id, graph_hash").
		Where("document_id = ? AND epoch = ? AND content_revision = ?", doc.ID, epoch, doc.Revision).
		Scan(&head)
	if r.Error != nil || r.RowsAffected == 0 {
		return r.Error
	}
	body, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	return tx.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "document_id"}, {Name: "revision"}},
		DoNothing: true,
	}).Create(&collabVersionRow{
		ID:           uuid.New(),
		DocumentID:   head.DocumentID,
		Epoch:        head.Epoch,
		Revision:     doc.Revision,
		DocumentJSON: platformdb.JSONB(body),
		ActorID:      actor,
		Reason:       reason,
		WriterTerm:   head.WriterTerm,
		CommitSeq:    head.CommitSeq,
		StateID:      head.StateID,
		GraphHash:    head.GraphHash,
	}).Error
}

// pruneYjsCheckpoint removes only a superseded head with no historical owner.
// The document lock serializes references; foreign keys also protect retention.
func pruneYjsCheckpoint(tx *gorm.DB, document, state uuid.UUID) error {
	return tx.Table("canvas.collab_checkpoint").
		Where("document_id = ? AND id = ?", document, state).
		Where("NOT EXISTS(SELECT 1 FROM canvas.collab_document d WHERE d.document_id = canvas.collab_checkpoint.document_id AND d.state_id = canvas.collab_checkpoint.id)").
		Where("NOT EXISTS(SELECT 1 FROM canvas.collab_version v WHERE v.document_id = canvas.collab_checkpoint.document_id AND v.state_id = canvas.collab_checkpoint.id)").
		Delete(nil).Error
}

// YjsVersions lists metadata without reading every historical body.
func (s *Store) YjsVersions(ctx context.Context, a identity.Principal, id uuid.UUID, before application.Revision) ([]application.YjsVersion, error) {
	result := []application.YjsVersion{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		p, err := documentProject(tx, id)
		if err != nil {
			return err
		}
		if err = s.authorize(tx, a, p, false); err != nil {
			return err
		}
		limit := int64(before)
		if limit == 0 {
			limit = math.MaxInt64
		}
		return tx.Table("canvas.collab_version").
			Select("id, epoch, revision, created_at, reason").
			Where("document_id = ? AND revision < ?", id, limit).
			Order("revision DESC").
			Limit(30).
			Scan(&result).Error
	})
	return result, err
}
func loadYjsVersion(tx *gorm.DB, id, version uuid.UUID) (domain.Document, error) {
	var row struct {
		DocumentJSON []byte
		Epoch        uuid.UUID
		Revision     application.Revision
		IsPosition   bool
	}
	result := tx.Table("canvas.collab_version").
		Select("document_json, epoch, revision, jsonb_exists(document_json, 'position_base_revision') AS is_position").
		Where("document_id = ? AND id = ?", id, version).
		Scan(&row)
	if result.Error != nil {
		return domain.Document{}, result.Error
	}
	if result.RowsAffected != 1 {
		return domain.Document{}, &domain.OperationError{Code: "version_unavailable"}
	}
	if row.IsPosition {
		return positionHistory(tx, id, row.Epoch, row.Revision, row.DocumentJSON)
	}
	var doc domain.Document
	if err := json.Unmarshal(row.DocumentJSON, &doc); err != nil {
		return doc, err
	}
	return doc, nil
}

// YjsVersionState prepares a read-only source with current label tombstones retained.
func (s *Store) YjsVersionState(ctx context.Context, a identity.Principal, id, version uuid.UUID, restore bool) (application.YjsState, error) {
	var result application.YjsState
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		p, err := documentProject(tx, id)
		if err != nil {
			return err
		}
		if err = s.authorize(tx, a, p, false); err != nil {
			return err
		}
		doc, err := loadYjsVersion(tx, id, version)
		if err != nil {
			return err
		}
		if restore {
			current, err := load(tx, id, true)
			if err != nil {
				return err
			}
			if err = prepareYjsHistory(tx, current, &doc); err != nil {
				return err
			}
		}
		result = application.YjsState{YjsBinding: application.YjsBinding{DocumentID: id}, Document: application.Snapshot(doc)}
		return nil
	})
	return result, err
}
func restoreHash(input application.YjsRestore) string {
	body, _ := json.Marshal(input)
	return requestHash("yjs-restore/v1", body)
}
func resolveYjsRestore(tx *gorm.DB, actor, id uuid.UUID, input application.YjsRestore) (*application.YjsRestoreResult, error) {
	var row struct {
		RequestHash  string
		ResponseBody []byte
	}
	r := tx.Table("canvas.collab_control_receipt").
		Select("request_hash, response_body").
		Where("document_id = ? AND actor_id = ? AND session_id = ? AND command_id = ?", id, actor, input.SessionID, input.ID).
		Scan(&row)
	if r.Error != nil {
		return nil, r.Error
	}
	if r.RowsAffected == 0 {
		return nil, nil
	}
	if row.RequestHash != restoreHash(input) {
		return nil, application.ErrIdempotencyConflict
	}
	var result application.YjsRestoreResult
	if err := json.Unmarshal(row.ResponseBody, &result); err != nil {
		return nil, err
	}
	return &result, nil
}

// ResolveYjsRestore checks current read access before original-outcome lookup.
func (s *Store) ResolveYjsRestore(ctx context.Context, a identity.Principal, id uuid.UUID, input application.YjsRestore) (*application.YjsRestoreResult, error) {
	var result *application.YjsRestoreResult
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		p, err := documentProject(tx, id)
		if err != nil {
			return err
		}
		if err = s.authorize(tx, a, p, false); err != nil {
			return err
		}
		result, err = resolveYjsRestore(tx, a.ID, id, input)
		return err
	})
	return result, err
}

// CommitYjsRestore atomically validates historical sources and advances the epoch.
func (s *Store) CommitYjsRestore(ctx context.Context, a identity.Principal, base application.YjsState, input application.YjsRestore, candidate application.YjsCandidate) (application.YjsRestoreResult, error) {
	var result application.YjsRestoreResult
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		id := base.DocumentID
		p, err := documentProject(tx, id)
		if err != nil {
			return err
		}
		if err = s.authorize(tx, a, p, true); err != nil {
			return err
		}
		current, err := load(tx, id, true)
		if err != nil {
			return err
		}
		replay, err := resolveYjsRestore(tx, a.ID, id, input)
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
		if row.Epoch != input.Epoch || row.CommitSeq != int64(input.CommitSeq) || row.WriterTerm != int64(base.WriterTerm) || current.Revision != int64(base.Document.Revision) {
			return application.ErrYjsContention
		}
		if current.ReadOnlyReason != "" {
			return domain.ErrGraphReadOnly
		}
		if current.Revision == math.MaxInt64 {
			return domain.ErrInvalidCommand
		}
		target, err := loadYjsVersion(tx, id, input.VersionID)
		if err != nil {
			return err
		}
		if err = prepareYjsHistory(tx, current, &target); err != nil {
			return err
		}
		if !yjsEditableProjectionEqual(application.Snapshot(target), candidate.Projection) {
			return domain.ErrInvalidCommand
		}
		if domain.StoryboardContentChanged(current, target) {
			return domain.ErrStoryboardConflict
		}
		if err = domain.ValidateGraph(target); err != nil {
			return err
		}
		if err = s.validateComposerReferences(ctx, tx, a, p, target.Nodes); err != nil {
			return err
		}
		commands := []domain.Command{}
		for _, node := range target.Nodes {
			commands = append(commands, domain.Command{Type: "AddNodes", Nodes: []domain.Node{node}})
		}
		if err = s.checkMediaReferences(ctx, tx, a, p, commands, target); err != nil {
			return err
		}
		if s.independent {
			refs, err := projectionRetainedMedia(current, target)
			if err != nil {
				return err
			}
			if err := FenceAssetReferences(tx, refs); err != nil {
				return err
			}
		}
		// The accepted history is the only source of restored identities. Versions
		// advance from the most recent lifetime, including currently deleted rows.
		for i := range target.Nodes {
			var versions struct {
				ContentVersion int64
				InputRevision  int64
			}
			if err = tx.Table("canvas.node").
				Select("content_version, input_revision").
				Where("document_id = ? AND id = ?", id, target.Nodes[i].ID).
				Scan(&versions).Error; err != nil {
				return err
			}
			target.Nodes[i].ContentVersion = max(versions.ContentVersion, target.Nodes[i].ContentVersion)
			target.Nodes[i].InputRevision = max(versions.InputRevision, target.Nodes[i].InputRevision)
			if target.Nodes[i].NodeType == domain.NodeTypeSubject || domain.IsDraft(target.Nodes[i]) {
				previous := target.Nodes[i].InputRevision
				if previous >= math.MaxInt32 {
					return domain.ErrInvalidCommand
				}
				target.Nodes[i].InputRevision = previous + 1
			}
		}
		if err = advanceContentVersions(current, &target); err != nil {
			return err
		}
		target.Revision = current.Revision + 1
		target.Name = current.Name
		target.Viewport = current.Viewport
		if err = recordYjsVersion(tx, current, row.Epoch, a.ID, "before_restore"); err != nil {
			return err
		}
		if err = setYjsDocumentID(tx, id); err != nil {
			return err
		}
		if err = saveGraphWithRestoration(tx, current, target, true); err != nil {
			return err
		}
		inputs := []domain.InputSnapshot{}
		for _, node := range target.Nodes {
			if node.Config.Subject != nil {
				inputs = append(inputs, domain.InputSnapshot{NodeID: node.ID, Revision: node.InputRevision, Subject: node.Config.Subject, Title: node.Title})
			}
			if domain.IsDraft(node) {
				effective, err := domain.GenerationInput(target, node)
				if err != nil {
					return err
				}
				inputs = append(inputs, domain.InputSnapshot{NodeID: node.ID, Revision: node.InputRevision, Draft: effective})
			}
		}
		if err = saveInputs(tx, a.ID, inputs); err != nil {
			return err
		}

		presentation, err := s.presentation(tx, a, p)
		if err != nil {
			return err
		}
		projectContent := id == presentation.MainCanvasID && domain.HasContentChanges(current, target)
		if projectContent && !s.independent {
			if err = s.project(tx).MarkProjectContentChanged(ctx, a, p); err != nil {
				return err
			}
		}
		if err = documentChanged(tx, a, id, p, target.Revision, projectContent && s.independent); err != nil {
			return err
		}
		effects := domain.DocumentEffects(current, target)
		refs, err := projectionRetainedMedia(current, target)
		if err != nil {
			return err
		}
		log := projectionLog{System: "yjs_history_restore", OriginalBase: current.Revision, Operations: []domain.Operation{}, Effects: effects, MediaReferences: refs}
		body, err := json.Marshal(log)
		if err != nil {
			return err
		}
		sessionID := input.SessionID
		if err = tx.Create(&commandLogRow{
			ID:               uuid.New(),
			DocumentID:       id,
			Revision:         target.Revision,
			Commands:         platformdb.JSONB(body),
			CreateBy:         a.ID,
			OpID:             input.ID.String(),
			BaseRevision:     current.Revision,
			OperationVersion: 1,
			ClientID:         &sessionID,
		}).Error; err != nil {
			return err
		}
		if err := setYjsConflictDocumentID(tx, id); err != nil {
			return err
		}
		checkpointID := uuid.New()
		if err = tx.Create(&collabCheckpointRow{
			ID:         checkpointID,
			DocumentID: id,
			State:      candidate.State,
		}).Error; err != nil {
			return err
		}
		if err = tx.Table("canvas.collab_document").
			Where("document_id = ?", id).
			Updates(map[string]any{
				"epoch":            candidate.Epoch,
				"writer_term":      candidate.WriterTerm,
				"commit_seq":       0,
				"guard_since":      0,
				"content_revision": target.Revision,
				"state_id":         checkpointID,
				"graph_hash":       candidate.GraphHash,
				"updated_at":       gorm.Expr("clock_timestamp()"),
			}).Error; err != nil {
			return err
		}
		if err = pruneYjsCheckpoint(tx, id, row.StateID); err != nil {
			return err
		}
		if err = recordYjsVersion(tx, target, candidate.Epoch, a.ID, "history_restore"); err != nil {
			return err
		}
		result = application.YjsRestoreResult{Epoch: candidate.Epoch, Revision: application.Revision(target.Revision)}
		body, _ = json.Marshal(result)
		if err = tx.Create(&collabControlReceiptRow{
			DocumentID:   id,
			ActorID:      a.ID,
			SessionID:    input.SessionID,
			CommandID:    input.ID,
			RequestHash:  restoreHash(input),
			ResponseBody: platformdb.JSONB(body),
		}).Error; err != nil {
			return err
		}
		return collaborationCommitted(tx, a, id, p, candidate.Epoch, 0, target.Revision)
	})
	return result, err
}

// Historical content never reclaims a display allocation used after that version.
func prepareYjsHistory(tx *gorm.DB, current domain.Document, target *domain.Document) error {
	target.Name = current.Name
	for i := range target.Nodes {
		n := &target.Nodes[i]
		var row struct{ Config []byte }
		if err := tx.Table("canvas.node").
			Select("config").
			Where("document_id = ? AND id = ?", current.ID, n.ID).
			Scan(&row).Error; err != nil {
			return err
		}
		var config domain.NodeConfig
		if len(row.Config) == 0 {
			continue
		}
		if err := json.Unmarshal(row.Config, &config); err != nil {
			return err
		}
		if config.Editor != nil && len(config.Editor.Metadata["referenceLabels"]) > 0 {
			if n.Config.Editor == nil {
				n.Config.Editor = &domain.EditorConfig{SchemaVersion: 1}
			}
			if n.Config.Editor.Metadata == nil {
				n.Config.Editor.Metadata = map[string]json.RawMessage{}
			}
			n.Config.Editor.Metadata["referenceLabels"] = config.Editor.Metadata["referenceLabels"]
		}
		if config.Composer == nil {
			continue
		}
		if n.Config.Composer == nil && len(config.Composer.LabelState.Allocations) == 0 {
			continue
		}
		if n.Config.Composer == nil {
			// Restoring a plain-text version retains later allocation tombstones.
			text := ""
			if n.Config.Text != nil {
				text = *n.Config.Text
			}
			paragraphs := []promptdomain.Paragraph{}
			for _, line := range strings.Split(text, "\n") {
				p := promptdomain.Paragraph{Type: "paragraph"}
				if line != "" {
					p.Content = []promptdomain.Inline{{Type: "text", Text: line}}
				}
				paragraphs = append(paragraphs, p)
			}
			n.Config.Composer = &promptdomain.Draft{SchemaVersion: 1, Document: promptdomain.Document{Type: "doc", Content: paragraphs}, References: []promptdomain.Reference{}, Params: map[string]any{}, LabelState: promptdomain.LabelState{HighWater: map[string]int64{"image": 0, "video": 0, "audio": 0, "subject": 0}, Allocations: map[string]promptdomain.LabelAllocation{}}}
			n.Config.Text = nil
			n.Config.Format = "tiptap"
			n.Config.FormatVersion = 1
		}
		labels := n.Config.Composer.LabelState
		for id, allocation := range config.Composer.LabelState.Allocations {
			if old, ok := labels.Allocations[id]; ok && old != allocation {
				return domain.ErrInvalidCommand
			}
			labels.Allocations[id] = allocation
		}
		for kind, n := range config.Composer.LabelState.HighWater {
			labels.HighWater[kind] = max(labels.HighWater[kind], n)
		}
		if err := n.Config.Composer.Validate(); err != nil {
			return err
		}
	}
	return nil
}
