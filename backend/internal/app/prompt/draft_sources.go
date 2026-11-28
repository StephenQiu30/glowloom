package prompt

import (
	"context"
	"errors"
	"fmt"
	"strconv"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgbible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/adapter/postgres"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

// DraftSources binds reference owners to the transaction used by drafts and Canvas.
func DraftSources(subjects func(*gorm.DB) prompt.SubjectSources) func(*gorm.DB) prompt.DraftSources {
	return func(tx *gorm.DB) prompt.DraftSources {
		owners := prompt.DraftSources{
			Media: draftMediaSources{pgmedia.NewDraftReferences(tx)},
			LegacySubject: func(ctx context.Context, project, entry, version uuid.UUID) (string, []domain.SourceMedia, error) {
				return legacySubjectSource(ctx, tx, project, entry, version)
			},
		}
		if subjects != nil {
			owners.Subjects = subjects(tx)
		}
		return owners
	}
}

type draftMediaSources struct{ pgmedia.DraftReferences }

func (s draftMediaSources) LockReference(ctx context.Context, project, id uuid.UUID, revision int64, kind string, ready bool) error {
	return draftMediaError(s.DraftReferences.LockReference(ctx, project, id, revision, mediadomain.Kind(kind), ready))
}

func (s draftMediaSources) ResolveUpload(ctx context.Context, project, actor, attempt uuid.UUID) (uuid.UUID, int64, string, error) {
	id, revision, kind, err := s.DraftReferences.ResolveUpload(ctx, project, actor, attempt)
	return id, revision, string(kind), draftMediaError(err)
}

func draftMediaError(err error) error {
	if errors.Is(err, media.ErrNotFound) {
		return fmt.Errorf("%w: %w", domain.ErrReferenceUnavailable, err)
	}
	return err
}

func legacySubjectSource(ctx context.Context, tx *gorm.DB, project, entry, version uuid.UUID) (string, []domain.SourceMedia, error) {
	subject, found, err := pgbible.ReadDraftSubjectVersion(ctx, tx, project, entry, version)
	if errors.Is(err, bible.ErrInvalidContent) {
		return "", nil, fmt.Errorf("%w: %w", domain.ErrReferenceUnavailable, err)
	}
	if err != nil {
		return "", nil, err
	}
	if !found {
		return "", nil, domain.ErrReferenceUnavailable
	}
	description := subject.Name
	if subject.Description != "" {
		description += "：" + subject.Description
	}
	images := make([]domain.SourceMedia, 0, len(subject.Images))
	for _, image := range subject.Images {
		images = append(images, domain.SourceMedia{
			SourceID: image.AssetID.String(), SourceVersion: strconv.FormatInt(image.Revision, 10), MediaKind: string(mediadomain.KindImage),
		})
	}
	return description, images, nil
}
