package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"slices"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	canvascontract "github.com/StephenQiu30/glowloom-server/backend/internal/media/contract"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type commandLogRow struct {
	ID               uuid.UUID        `gorm:"column:id"`
	DocumentID       uuid.UUID        `gorm:"column:document_id"`
	Revision         int64            `gorm:"column:revision"`
	Commands         platformdb.JSONB `gorm:"column:commands"`
	CreateBy         uuid.UUID        `gorm:"column:create_by"`
	OpID             string           `gorm:"column:op_id"`
	BaseRevision     int64            `gorm:"column:base_revision"`
	OperationVersion int              `gorm:"column:operation_version"`
	ClientID         *uuid.UUID       `gorm:"column:client_id"`
}

func (commandLogRow) TableName() string { return "canvas.command_log" }

// projectionLog records accepted business effects for retention and deletion proof.
// Historical command_log rows remain readable, but are never transformed/replayed.
type projectionLog struct {
	// Decode historical audit fields without interpreting or executing them.
	Original           json.RawMessage      `json:"original,omitempty"`
	OriginalOperations []json.RawMessage    `json:"original_operations,omitempty"`
	System             string               `json:"system,omitempty"`
	Name               string               `json:"name,omitempty"`
	OriginalBase       int64                `json:"original_base"`
	MediaReferences    []uuid.UUID          `json:"media_references"`
	Operations         []domain.Operation   `json:"operations"`
	Effects            []domain.Effect      `json:"effects"`
	Touches            []domain.FieldChange `json:"touches"`
}

// persistYjsProjection runs under CommitYjs's row lock and transaction. Operations
// describe a diff against that exact head; no client operation or rebase is accepted.
func (s *Store) persistYjsProjection(ctx context.Context, tx *gorm.DB, a identity.Principal, doc domain.Document, input application.YjsUpdate, plan application.YjsProjection, restore bool) (int64, error) {
	if doc.SchemaVersion != application.SchemaVersion {
		return 0, domain.ErrGraphReadOnly
	}
	if doc.Revision == math.MaxInt64 {
		return 0, &domain.OperationError{Code: "revision_limit"}
	}
	p, id := doc.ProjectID, doc.ID
	operations, candidate := plan.Operations, plan.Outcome
	if !input.StoryboardCommand && domain.StoryboardContentChanged(doc, candidate.Document) {
		return 0, &domain.OperationError{Code: "protected_storyboard"}
	}
	if err := s.projectionIdentities(tx, doc, operations); err != nil {
		return 0, err
	}
	sourceNodes := append(slices.Clone(candidate.Document.Nodes), candidate.IntermediateNodes...)
	commands := make([]domain.Command, 0, len(sourceNodes))
	for _, n := range sourceNodes {
		commands = append(commands, domain.Command{Type: "AddNodes", Nodes: []domain.Node{n}})
	}
	if err := s.checkMediaReferences(ctx, tx, a, p, commands, candidate.Document); err != nil {
		return 0, err
	}
	if err := s.validateComposerReferences(ctx, tx, a, p, sourceNodes); err != nil {
		return 0, err
	}
	refs, err := projectionRetainedMedia(doc, candidate.Document, domain.Document{Nodes: candidate.IntermediateNodes})
	if err != nil {
		return 0, err
	}
	if s.independent {
		if err := FenceAssetReferences(tx, refs); err != nil {
			return 0, err
		}
	}
	// A savepoint keeps deterministic identity collisions durable while rolling
	// back every graph/input/activity effect from this attempted batch.
	if err := tx.SavePoint("yjs_projection").Error; err != nil {
		return 0, err
	}
	updated := candidate.Document
	updated.Revision++
	updated.OperationVersion = 1
	if err := advanceContentVersions(doc, &updated); err != nil {
		return 0, err
	}
	if err := domain.ValidateDocumentCapacity(updated); err != nil {
		return 0, err
	}
	candidate.Effects = domain.DocumentEffects(doc, updated)
	if err := saveGraphWithRestoration(tx, doc, updated, restore); err != nil {
		var collision *identityConflict
		if errors.As(err, &collision) {
			if err := tx.RollbackTo("yjs_projection").Error; err != nil {
				return 0, err
			}
			return 0, &domain.OperationError{Code: "id_conflict"}
		}
		return 0, err
	}
	if err := tx.Table("canvas.document").Where("id = ?", id).Update("operation_version", 1).Error; err != nil {
		return 0, err
	}
	if err := saveInputs(tx, a.ID, candidate.Inputs); err != nil {
		return 0, err
	}
	candidate.Document = updated
	plan.Outcome = candidate
	return s.recordProjection(ctx, tx, a, doc, input, plan, refs)
}

func (s *Store) recordProjection(ctx context.Context, tx *gorm.DB, a identity.Principal, doc domain.Document, input application.YjsUpdate, plan application.YjsProjection, refs []uuid.UUID) (int64, error) {
	// A Yjs update identity is scoped to actor/session/epoch. Audit identities
	// must not accidentally collapse two sessions that reuse the same UUID.
	key := uuid.NewSHA1(input.UpdateID, []byte(a.ID.String()+input.SessionID.String()+input.Epoch.String())).String()
	operations, candidate := plan.Operations, plan.Outcome
	updated := candidate.Document
	id, p := doc.ID, doc.ProjectID
	if len(candidate.Effects) > 0 {
		presentation, err := s.presentation(tx, a, p)
		if err != nil {
			return 0, err
		}
		projectContent := id == presentation.MainCanvasID && domain.HasContentChanges(doc, updated)
		if projectContent && !s.independent {
			if err := s.project(tx).MarkProjectContentChanged(ctx, a, p); err != nil {
				return 0, err
			}
		}
		if err := documentChanged(tx, a, id, p, updated.Revision, projectContent && s.independent); err != nil {
			return 0, err
		}
		if len(candidate.Inputs) > 0 {
			if err := savedAuditCount(tx, a, updated, key, max(len(updated.Nodes), plan.TotalNodes)); err != nil {
				return 0, err
			}
		}
	}
	effects := candidate.Effects
	if effects == nil {
		effects = []domain.Effect{}
	}
	log := projectionLog{OriginalBase: doc.Revision, MediaReferences: refs, Operations: operations, Effects: effects, Touches: candidate.Changes}
	body, err := json.Marshal(log)
	if err != nil {
		return 0, err
	}
	if len(body) > maxMediaReferencePayloadBytes {
		return 0, &domain.OperationError{Code: "operation_too_large"}
	}
	// Use time-ordered IDs for append-heavy audit, version, checkpoint
	// and outbox indexes. Revision and commit_seq still order edits.
	logID, err := uuid.NewV7()
	if err != nil {
		return 0, err
	}
	// Check the expanded jsonb representation on the exact value inserted.
	// Do not send the entire audit payload to PostgreSQL twice.
	sessionID := input.SessionID
	write := tx.Create(&commandLogRow{
		ID:               logID,
		DocumentID:       id,
		Revision:         updated.Revision,
		Commands:         platformdb.JSONB(body),
		CreateBy:         a.ID,
		OpID:             key,
		BaseRevision:     doc.Revision,
		OperationVersion: 1,
		ClientID:         &sessionID,
	})
	if write.Error != nil {
		return 0, write.Error
	}
	var expandedBytes int64
	if err := tx.Table("canvas.command_log").
		Select("octet_length(commands::text)").
		Where("id = ?", logID).
		Scan(&expandedBytes).Error; err != nil {
		return 0, err
	}
	if expandedBytes > maxMediaReferencePayloadBytes {
		return 0, &domain.OperationError{Code: "operation_too_large"}
	}
	return updated.Revision, nil
}
func (s *Store) projectionIdentities(tx *gorm.DB, doc domain.Document, ops []domain.Operation) error {
	for _, op := range ops {
		table := ""
		var id uuid.UUID
		if op.Type == "create_node" && op.Node != nil {
			table = "canvas.node"
			id = op.Node.ID
		}
		if op.Type == "connect" && op.Edge != nil {
			table = "canvas.edge"
			id = op.Edge.ID
		}
		if table != "" {
			var needle []byte
			// Only the immutable identity belongs in the containment query.
			if op.Node != nil {
				needle, _ = json.Marshal(map[string]any{"operations": []any{map[string]any{"type": "create_node", "node": map[string]any{"id": id}}}})
			} else {
				needle, _ = json.Marshal(map[string]any{"operations": []any{map[string]any{"type": "connect", "edge": map[string]any{"id": id}}}})
			}
			var used int
			// State the partial index predicate explicitly. A generic plan
			// cannot infer the operation type from the bound JSON needle.
			if err := tx.Table("canvas.command_log").
				Select("1").
				Where("document_id = ? AND operation_version = 1", doc.ID).
				Where(`commands @> '{"operations":[{"type":"create_node"}]}'::jsonb OR commands @> '{"operations":[{"type":"connect"}]}'::jsonb`).
				Where("commands @> ?::jsonb", platformdb.JSONB(needle)).
				Limit(1).
				Scan(&used).Error; err != nil {
				return err
			}
			if used == 1 {
				return &domain.OperationError{Code: "id_conflict"}
			}
			var count int64
			// table is a closed constant selected above, never client SQL.
			if err := tx.Table(table).Where("id = ?", id).Count(&count).Error; err != nil {
				return err
			}
			if count > 0 {
				return &domain.OperationError{Code: "id_conflict"}
			}
		}
	}
	return nil
}

func projectionBusinessCode(err error) string {
	var rejection *domain.OperationError
	switch {
	case errors.As(err, &rejection):
		return rejection.Code
	case errors.Is(err, domain.ErrGraphReadOnly):
		return "canvas_graph_read_only"
	case errors.Is(err, domain.ErrInvalidSequence):
		return "invalid_text_operation"
	case errors.Is(err, domain.ErrInvalidCommand):
		return "invalid_operation"
	case errors.Is(err, domain.ErrUnsupportedCommand):
		return "protected_target"
	case errors.Is(err, promptdomain.ErrReferenceUnavailable):
		return "source_unavailable"
	case errors.Is(err, promptdomain.ErrInvalidDraft):
		return "invalid_operation"
	case errors.Is(err, media.ErrNotFound), errors.Is(err, canvascontract.ErrAssetFenced):
		return "source_unavailable"
	default:
		return ""
	}
}

// History keeps immutable asset identities needed for owning retention admission.
// This compact index contains no URL, source body or full-node snapshot.
func projectionRetainedMedia(documents ...domain.Document) ([]uuid.UUID, error) {
	refs := []uuid.UUID{}
	seen := map[uuid.UUID]bool{}
	for _, document := range documents {
		for _, node := range document.Nodes {
			ids, err := configMediaReferences(node.Config)
			if err != nil {
				return nil, err
			}
			if node.RefType == domain.RefTypeMediaAsset && node.RefID != nil {
				ids = append(ids, *node.RefID)
			}
			for _, id := range ids {
				if id == uuid.Nil {
					return nil, domain.ErrInvalidCommand
				}
				if !seen[id] {
					seen[id] = true
					refs = append(refs, id)
				}
			}
		}
	}
	return refs, nil
}
