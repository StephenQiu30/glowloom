package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

// LiveMainCanvasProjection verifies the project binding against a live document
// within the same SQL statement. The binding supplies project_id and canvas_id.
func LiveMainCanvasProjection(tx, binding *gorm.DB, lock bool) *gorm.DB {
	query := tx.Table("canvas.document AS d").Select("d.project_id, d.id AS canvas_id").
		Joins("JOIN (?) AS binding ON binding.canvas_id = d.id AND binding.project_id = d.project_id", binding).
		Where("NOT d.is_delete")
	if lock {
		query = query.Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "d"}})
	}
	return query
}

// LockQuoteDocumentRevision reads the revision while holding the authorized
// project's canvas row until the caller's quote transaction ends.
func LockQuoteDocumentRevision(ctx context.Context, tx *gorm.DB, projectID, canvasID uuid.UUID) (int64, error) {
	var revision int64
	err := tx.WithContext(ctx).Table("canvas.document").Select("revision").
		Where("id = ? AND project_id = ? AND NOT is_delete", canvasID, projectID).
		Clauses(clause.Locking{Strength: "SHARE"}).Row().Scan(&revision)
	return revision, err
}

// LockOrdinaryQuoteSource verifies node provenance and returns the content version
// protected by share locks until the quote transaction ends.
func LockOrdinaryQuoteSource(tx *gorm.DB, project, canvas, node uuid.UUID, revision int64) (int64, bool, error) {
	var target struct{ ContentVersion int64 }
	result := tx.Table("canvas.document AS d").
		Select("n.content_version").
		Joins("JOIN canvas.node AS n ON n.document_id = d.id").
		Where("d.id = ? AND d.project_id = ? AND d.revision = ? AND n.id = ? AND n.node_type <> ? AND NOT d.is_delete AND NOT n.is_delete",
			canvas, project, revision, node, domain.NodeTypeStoryboard).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "d, n", Raw: true}}).
		Scan(&target)
	return target.ContentVersion, result.RowsAffected == 1, result.Error
}

// ReadQuoteSource resolves one saved node under the document share lock in the
// already-authorized quote transaction. A storyboard confirmation can accept
// a newer document revision when the individual shot revision still matches.
func ReadQuoteSource(tx *gorm.DB, project uuid.UUID, key application.QuoteSourceKey, exactRevision bool) (application.QuoteSource, error) {
	var document struct {
		Revision int64
		Kind     string
	}
	read := tx.Table("canvas.document").
		Select("revision, kind").
		Where("id = ?::uuid AND project_id = ?::uuid AND NOT is_delete", key.CanvasID, project).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&document)
	if read.Error != nil {
		return application.QuoteSource{}, fmt.Errorf("lock quote canvas source: %w", read.Error)
	}
	if read.RowsAffected != 1 {
		return application.QuoteSource{}, application.ErrNotFound
	}
	if key.Revision > document.Revision || (exactRevision && key.Revision != document.Revision) {
		return application.QuoteSource{}, &application.RevisionConflict{CurrentRevision: document.Revision}
	}
	var node struct{ NodeType, Config string }
	read = tx.Table("canvas.node").
		Select("node_type, config::text AS config").
		Where("id = ?::uuid AND document_id = ?::uuid AND NOT is_delete", key.NodeID, key.CanvasID).
		Scan(&node)
	if read.Error != nil {
		return application.QuoteSource{}, fmt.Errorf("read quote canvas node: %w", read.Error)
	}
	if read.RowsAffected != 1 {
		return application.QuoteSource{}, application.ErrNotFound
	}
	if node.NodeType == domain.NodeTypeStoryboard || key.ShotID != nil {
		if document.Kind != "canvas" || node.NodeType != domain.NodeTypeStoryboard || key.ShotID == nil || key.ShotRevision == nil {
			return application.QuoteSource{}, domain.ErrInvalidCommand
		}
		var config domain.NodeConfig
		if json.Unmarshal([]byte(node.Config), &config) != nil || config.IsOpaque() || config.Storyboard == nil {
			return application.QuoteSource{}, domain.ErrInvalidCommand
		}
		for _, shot := range config.Storyboard.Shots {
			if shot.ID != *key.ShotID {
				continue
			}
			if shot.Revision != *key.ShotRevision {
				return application.QuoteSource{}, domain.ErrStoryboardConflict
			}
			return application.QuoteSource{Shot: &shot.StoryboardDraft}, nil
		}
		return application.QuoteSource{}, domain.ErrStoryboardConflict
	}
	switch node.NodeType {
	case domain.NodeTypeGeneration:
		var config domain.NodeConfig
		if key.RowID != nil || json.Unmarshal([]byte(node.Config), &config) != nil || config.Generation == nil {
			return application.QuoteSource{}, domain.ErrInvalidCommand
		}
		return application.QuoteSource{Generation: config.Generation}, nil
	case domain.NodeTypeBatchTable:
		var config domain.NodeConfig
		if key.RowID == nil || json.Unmarshal([]byte(node.Config), &config) != nil || config.BatchTable == nil || config.BatchTable.Concurrency < 1 || config.BatchTable.Concurrency > 32 {
			return application.QuoteSource{}, domain.ErrInvalidCommand
		}
		return selectQuoteBatch(tx, key, *config.BatchTable)
	default:
		if key.RowID != nil {
			return application.QuoteSource{}, domain.ErrInvalidCommand
		}
		return application.QuoteSource{}, nil
	}
}

func selectQuoteBatch(tx *gorm.DB, key application.QuoteSourceKey, batch domain.BatchTableConfig) (application.QuoteSource, error) {
	for _, row := range batch.Rows {
		if row.ID != *key.RowID {
			continue
		}
		if !row.Enabled {
			break
		}
		prompt := strings.TrimSpace(batch.GlobalPrompt)
		if prompt == "" {
			prompt = row.Prompt
		}
		return application.QuoteSource{Batch: &application.QuoteBatch{
			Mode: batch.Mode, Prompt: prompt, OutputCount: batch.OutputCount, Concurrency: batch.Concurrency,
			Params: batch.Params, ModelProfileID: batch.ModelProfileID,
			ReadAssets: func() ([]uuid.UUID, error) { return readQuoteBatchAssets(tx, key.CanvasID, row.InputNodeIDs) },
		}}, nil
	}
	return application.QuoteSource{}, domain.ErrInvalidCommand
}

func readQuoteBatchAssets(tx *gorm.DB, canvas uuid.UUID, nodes []*uuid.UUID) ([]uuid.UUID, error) {
	assets := make([]uuid.UUID, 0, len(nodes))
	for _, nodeID := range nodes {
		if nodeID == nil {
			continue
		}
		var ref struct{ RefID *uuid.UUID }
		read := tx.Table("canvas.node").
			Select("ref_id").
			Where("id = ?::uuid AND document_id = ?::uuid AND node_type = ? AND ref_type = ? AND NOT is_delete", *nodeID, canvas, domain.NodeTypeImage, domain.RefTypeMediaAsset).
			Scan(&ref)
		if read.Error != nil {
			return nil, fmt.Errorf("read source reference node: %w", read.Error)
		}
		if read.RowsAffected != 1 || ref.RefID == nil {
			return nil, domain.ErrInvalidCommand
		}
		assets = append(assets, *ref.RefID)
	}
	return assets, nil
}

// LiveGoalNode checks the saved node and minimum document revision for new intent.
func LiveGoalNode(ctx context.Context, tx *gorm.DB, project, canvas, node uuid.UUID, revision int64) (bool, error) {
	var count int64
	err := tx.WithContext(ctx).Table("canvas.document AS d").
		Joins("JOIN canvas.node n ON n.document_id = d.id AND NOT n.is_delete").
		Where("d.id = ? AND d.project_id = ? AND NOT d.is_delete AND n.id = ? AND d.revision >= ?", canvas, project, node, revision).
		Count(&count).Error
	return count == 1, err
}
