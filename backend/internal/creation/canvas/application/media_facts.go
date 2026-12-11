package application

import (
	"context"

	"github.com/google/uuid"

	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

// MediaFactsResolver loads live, versioned project facts outside Canvas locks.
type MediaFactsResolver func(context.Context, []uuid.UUID) (map[uuid.UUID]media.AssetSummary, error)

type preparedMediaKey struct{}

type mediaPreparation interface {
	PrepareYjsMedia(context.Context, DocumentDTO) (map[uuid.UUID]media.AssetSummary, error)
}

// ReadPreparedMedia returns a previously resolved media fact from the request context.
func ReadPreparedMedia(ctx context.Context, id uuid.UUID) (media.AssetSummary, bool) {
	facts, _ := ctx.Value(preparedMediaKey{}).(map[uuid.UUID]media.AssetSummary)
	fact, ok := facts[id]
	return fact, ok
}

func (s *YjsService) prepareMedia(ctx context.Context, document DocumentDTO) (map[uuid.UUID]media.AssetSummary, error) {
	if reader, ok := s.store.(mediaPreparation); ok {
		return reader.PrepareYjsMedia(ctx, document)
	}
	return nil, nil
}
