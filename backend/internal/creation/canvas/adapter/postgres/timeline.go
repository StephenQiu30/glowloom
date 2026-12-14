package postgres

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

// FreezeTimeline resolves only same-document nodes and authorized project media.
// When the store is constructed with an outer transaction, GORM uses a savepoint;
// the document and media locks remain held until the caller commits the export job.
func (s *Store) FreezeTimeline(ctx context.Context, actor identityapp.Principal, project, canvas, node uuid.UUID, revision int64) (domain.TimelineConfig, error) {
	var result domain.TimelineConfig
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorize(tx, actor, project, true); err != nil {
			return err
		}
		doc, err := s.mediaSourceDocument(ctx, tx, actor, canvas)
		if err != nil {
			return err
		}
		if doc.ProjectID != project {
			return application.ErrNotFound
		}
		if doc.ReadOnlyReason != "" {
			return fmt.Errorf("%w: %w", domain.ErrInvalidCommand, domain.ErrGraphReadOnly)
		}
		if doc.Revision != revision {
			return &application.RevisionConflict{CurrentRevision: doc.Revision}
		}
		byID := make(map[uuid.UUID]domain.Node, len(doc.Nodes))
		for _, current := range doc.Nodes {
			byID[current.ID] = current
		}
		target, found := byID[node]
		if !found {
			return application.ErrNotFound
		}
		if target.NodeType != domain.NodeTypeTimeline || target.NodeAction != domain.NodeActionTool || target.Config.Timeline == nil {
			return domain.ErrInvalidCommand
		}
		if err := target.Config.Timeline.Validate(); err != nil {
			return err
		}
		raw, err := json.Marshal(target.Config.Timeline)
		if err != nil {
			return fmt.Errorf("copy timeline input: %w", err)
		}
		if err := json.Unmarshal(raw, &result); err != nil {
			return fmt.Errorf("decode timeline input: %w", err)
		}
		checked := make(map[uuid.UUID]mediaapp.AssetSummary)
		for i := range result.Clips {
			clip := &result.Clips[i]
			if clip.Kind == "text" || clip.Kind == "subtitle" {
				continue
			}
			if clip.NodeID != nil {
				reference, ok := byID[*clip.NodeID]
				if !ok || reference.NodeType != clip.Kind || reference.RefType != domain.RefTypeMediaAsset || reference.RefID == nil || clip.AssetID != nil && *clip.AssetID != *reference.RefID {
					return domain.ErrInvalidCommand
				}
				assetID := *reference.RefID
				clip.AssetID = &assetID
			}
			if clip.AssetID == nil || s.media == nil {
				return domain.ErrInvalidCommand
			}
			asset, already := checked[*clip.AssetID]
			if !already {
				var err error
				asset, err = s.media(tx).Reference(ctx, actor, project, *clip.AssetID)
				if err != nil {
					return err
				}
				checked[*clip.AssetID] = asset
			}
			if asset.Kind != clip.Kind {
				return domain.ErrInvalidCommand
			}
			if clip.Crop != nil && (asset.Width == nil || asset.Height == nil || clip.Crop.X+clip.Crop.Width > *asset.Width || clip.Crop.Y+clip.Crop.Height > *asset.Height) {
				return domain.ErrInvalidCommand
			}
		}
		return result.Validate()
	})
	return result, err
}

// ProductionReader provides the committed document to Backend media admission.
type ProductionReader interface {
	ProductionState(context.Context, *gorm.DB, identityapp.Principal, uuid.UUID) (application.YjsState, error)
}

// WithProductionReader selects independent projections for saved media and exports.
func (s *Store) WithProductionReader(owner ProductionReader) *Store {
	s.projection = owner
	return s
}

func (s *Store) mediaSourceDocument(ctx context.Context, tx *gorm.DB, actor identityapp.Principal, id uuid.UUID) (domain.Document, error) {
	if s.projection == nil {
		return load(tx, id, false)
	}
	state, err := s.projection.ProductionState(ctx, tx, actor, id)
	return state.CommandDocument, err
}
