package postgres

import (
	"context"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

type preparedMediaReader struct{}

func (preparedMediaReader) Reference(ctx context.Context, actor identity.Principal, project, asset uuid.UUID) (media.AssetSummary, error) {
	if _, err := admissionForProject(ctx, actor, project); err != nil {
		return media.AssetSummary{}, err
	}
	value, ok := application.ReadPreparedMedia(ctx, asset)
	if !ok || value.ProjectID != project || value.ID != asset {
		return media.AssetSummary{}, media.ErrNotFound
	}
	return value, nil
}

// PrepareYjsMedia reads only the candidate's referenced identities while no
// Canvas transaction is open. The commit validates the resulting facts and the
// local purge fence against the exact candidate baseline.
func (s *Store) PrepareYjsMedia(ctx context.Context, document application.DocumentDTO) (map[uuid.UUID]media.AssetSummary, error) {
	if !s.independent {
		return nil, nil
	}
	ids, err := RetainedMediaIDs(document)
	if err != nil || len(ids) == 0 {
		return nil, err
	}
	access, ok := application.ReadAccessAdmission(ctx)
	if !ok || access.DocumentID != document.ID || access.ProjectID != document.ProjectID || !access.Writable || access.MediaFacts == nil {
		return nil, media.ErrUnavailable
	}
	return access.MediaFacts(ctx, ids)
}

// RetainedMediaIDs resolves all references from a prospective Canvas projection.
func RetainedMediaIDs(document application.DocumentDTO) ([]uuid.UUID, error) {
	nodes := make([]domain.Node, 0, len(document.Nodes))
	for _, item := range document.Nodes {
		node := domain.Node{Config: item.Config, RefType: item.RefType, RefID: item.RefID}
		if item.MediaRef != nil && !item.MediaRef.Empty {
			node.RefType = domain.RefTypeMediaAsset
			node.RefID = &item.MediaRef.AssetID
		}
		nodes = append(nodes, node)
	}
	return projectionRetainedMedia(domain.Document{Nodes: nodes})
}

// LockReference checks Backend's prepared identity. The projection transaction
// also fences these assets against concurrent purge before accepting the edit.
func (preparedMediaReader) LockReference(ctx context.Context, project, id uuid.UUID, revision int64, kind string, ready bool) error {
	fact, ok := application.ReadPreparedMedia(ctx, id)
	if !ok || fact.ID != id || fact.ProjectID != project || fact.Revision != revision || fact.Kind != kind || ready {
		return promptdomain.ErrReferenceUnavailable
	}
	return nil
}

// Private upload receipts stay with Backend. Only a verified asset can be pinned.
func (preparedMediaReader) HasUploadAttempt(context.Context, uuid.UUID, uuid.UUID, uuid.UUID) (bool, error) {
	return false, promptdomain.ErrReferenceUnavailable
}
func (preparedMediaReader) ResolveUpload(context.Context, uuid.UUID, uuid.UUID, uuid.UUID) (uuid.UUID, int64, string, error) {
	return uuid.Nil, 0, "", promptdomain.ErrReferenceUnavailable
}
