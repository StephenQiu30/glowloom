package postgres

import (
	"context"
	"strconv"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

// ResolveUpload returns only the current actor's original successful upload attempt.
func (s *DraftStore) ResolveUpload(ctx context.Context, a application.Actor, p, attempt uuid.UUID) (application.UploadResolution, error) {
	var out application.UploadResolution
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorize(ctx, tx, a, p, false); err != nil {
			return err
		}
		sources := s.sources(tx)
		if sources.Media == nil {
			return errUnavailable
		}
		id, revision, kind, err := sources.Media.ResolveUpload(ctx, p, a.ID, attempt)
		if err != nil || id == uuid.Nil {
			return err
		}
		out = application.UploadResolution{
			Found: true, MediaKind: kind,
			Source: &domain.ReferenceSource{Kind: "media", SourceID: id.String(), SourceVersion: strconv.FormatInt(revision, 10)},
		}
		return nil
	})
	return out, err
}
