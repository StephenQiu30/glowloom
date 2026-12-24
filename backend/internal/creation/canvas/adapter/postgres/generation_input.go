package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

// GenerationInputs reads locked source facts for Prompt's generation requests.
type GenerationInputs struct{ tx *gorm.DB }

// NewGenerationInputs binds the canvas read port to its caller's transaction.
func NewGenerationInputs(tx *gorm.DB) *GenerationInputs {
	return &GenerationInputs{tx: tx}
}

// ReadCanvasInput retains canvas locks and effective input facts through the caller's transaction.
func (s *GenerationInputs) ReadCanvasInput(ctx context.Context, project uuid.UUID, source promptdomain.InputSource, revision promptapp.CanvasRevisionPolicy) (promptapp.CanvasInput, error) {
	var out promptapp.CanvasInput
	tx := s.tx.WithContext(ctx)
	var document struct {
		Revision      int64
		SchemaVersion int
	}
	r := tx.Table("canvas.document").
		Select("revision, schema_version").
		Where("id = ? AND project_id = ? AND NOT is_delete", source.CanvasID, project).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&document)
	if r.Error != nil {
		return out, r.Error
	}
	if r.RowsAffected != 1 || (revision != promptapp.MatchInputRevision && document.Revision != source.CanvasRevision) {
		return out, promptdomain.ErrInputStale
	}
	if document.SchemaVersion != application.SchemaVersion {
		return out, fmt.Errorf("%w: %w", promptdomain.ErrInputStale, domain.ErrGraphReadOnly)
	}
	graph := domain.Document{ID: source.CanvasID}
	if err := loadGraphRows(tx, &graph); err != nil {
		var configErr graphNodeConfigError
		if errors.As(err, &configErr) {
			return out, fmt.Errorf("%w: %w: decode input graph: %w", promptdomain.ErrInputStale, domain.ErrGraphReadOnly, configErr.error)
		}
		return out, err
	}
	// The generation snapshot previously used JSON decoding, which rejected
	// non-finite geometry anywhere in the graph. The shared SQL scan can read it.
	for _, node := range graph.Nodes {
		if !finiteGeometryValue(node.X) || !finiteGeometryValue(node.Y) ||
			(node.Width != nil && !finiteGeometryValue(*node.Width)) ||
			(node.Height != nil && !finiteGeometryValue(*node.Height)) {
			return out, fmt.Errorf("%w: %w: non-finite node geometry", promptdomain.ErrInputStale, domain.ErrGraphReadOnly)
		}
	}
	if err := domain.ValidateGraph(graph); err != nil {
		return out, fmt.Errorf("%w: %w: %w", promptdomain.ErrInputStale, domain.ErrGraphReadOnly, err)
	}
	// Recheck the persisted node under its share lock. SQL also preserves the
	// distinction between a missing composer and an explicit JSON null.

	var row struct {
		InputRevision  int64
		ContentVersion int64
		Config         []byte
	}
	r = tx.Table("canvas.node").
		Select("input_revision, content_version, config").
		Where("id = ? AND document_id = ? AND NOT is_delete", source.NodeID, source.CanvasID).
		Where("node_type IN ? OR (node_type IN ? AND node_action = ? AND config->'draft'->'composer' IS NOT NULL)",
			[]string{"image_generation", "video_generation"}, []string{"text", "image", "video", "audio"}, "resource").
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&row)
	if r.Error != nil {
		return out, r.Error
	}
	if r.RowsAffected != 1 || row.InputRevision != source.InputRevision {
		return out, promptdomain.ErrInputStale
	}
	var config domain.NodeConfig
	if json.Unmarshal(row.Config, &config) != nil || config.Draft == nil || config.Draft.Composer == nil {
		return out, promptdomain.ErrInvalidDraft
	}
	for _, node := range graph.Nodes {
		if node.ID != source.NodeID {
			continue
		}
		effective, err := domain.GenerationInput(graph, node)
		if err != nil || effective.Composer == nil {
			return out, promptdomain.ErrInvalidDraft
		}
		out.Draft = *effective.Composer
		out.ContentVersion = row.ContentVersion
		references, err := domain.SubjectConnectionReferences(graph, node)
		out.SubjectReferences = references
		return out, err
	}
	return out, nil
}

func finiteGeometryValue(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0)
}

// CheckCanvasInputOwner checks only live ownership so recovery survives edits.
func (s *GenerationInputs) CheckCanvasInputOwner(ctx context.Context, project uuid.UUID, owner promptdomain.InputOwner) error {
	var found int
	result := s.tx.WithContext(ctx).Table("canvas.document AS d").
		Select("1").
		Joins("JOIN canvas.node AS n ON n.document_id = d.id").
		Where("d.id = ? AND d.project_id = ? AND n.id = ? AND NOT d.is_delete AND NOT n.is_delete", owner.CanvasID, project, owner.NodeID).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "d, n", Raw: true}}).
		Scan(&found)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return promptapp.ErrDraftNotFound
	}
	return nil
}

// ReadGenerationInput binds the requested node to the active registration and
// reads its facts under one Canvas transaction. An owner check needs no draft.
func (s *ServiceLifecycle) ReadGenerationInput(ctx context.Context, scope, project uuid.UUID, source promptdomain.InputSource, policy promptapp.CanvasRevisionPolicy) (promptapp.CanvasInput, error) {
	var out promptapp.CanvasInput
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var registered int
		r := tx.Table("canvas.project_registration").
			Select("1").
			Where("project_id = ? AND scope_id = ? AND state = ?", project, scope, "created").
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&registered)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return promptapp.ErrDraftNotFound
		}
		reader := NewGenerationInputs(tx)
		if source.CanvasRevision == 0 {
			return reader.CheckCanvasInputOwner(ctx, project, source.Owner())
		}
		if source.InputRevision == 0 {
			version, found, err := LockOrdinaryQuoteSource(tx, project, source.CanvasID, source.NodeID, source.CanvasRevision)
			if err != nil {
				return err
			}
			if !found {
				return promptdomain.ErrInputStale
			}
			out.ContentVersion = version
			return nil
		}
		var err error
		out, err = reader.ReadCanvasInput(ctx, project, source, policy)
		return err
	})
	return out, err
}
