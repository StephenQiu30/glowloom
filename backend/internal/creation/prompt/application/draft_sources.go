package application

import (
	"context"
	"strconv"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

// DraftMediaSources checks fixed identities in the already authorized project
// transaction. The media owner decides whether a reference is ready.
type DraftMediaSources interface {
	LockReference(ctx context.Context, project, id uuid.UUID, revision int64, kind string, ready bool) error
	HasUploadAttempt(ctx context.Context, project, actor, attempt uuid.UUID) (bool, error)
	ResolveUpload(ctx context.Context, project, actor, attempt uuid.UUID) (id uuid.UUID, revision int64, kind string, err error)
}

// DraftSources supplies the owners needed by both standalone and canvas drafts.
type DraftSources struct {
	Media         DraftMediaSources
	Subjects      SubjectSources
	LegacySubject func(ctx context.Context, project, entry, version uuid.UUID) (description string, media []domain.SourceMedia, err error)
}

// Validate rechecks pinned sources in the caller's transaction. Drafts may
// retain pending slots, while generation requires ready and exact facts.
func (owners DraftSources) Validate(ctx context.Context, actor Actor, project uuid.UUID, draft domain.Draft, ready bool) error {
	for _, ref := range draft.References {
		source := ref.Source
		var err error
		switch source.Kind {
		case "pending_upload":
			err = owners.checkPendingUpload(ctx, actor, project, source, ready)
		case "media":
			media := domain.SourceMedia{SourceID: source.SourceID, SourceVersion: source.SourceVersion, MediaKind: ref.MediaKind}
			err = owners.checkMedia(ctx, project, media, ready)
		case "subject", "canvas_subject":
			err = owners.checkSubject(ctx, actor, project, source, ready)
		default:
			return domain.ErrInvalidDraft
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (owners DraftSources) checkPendingUpload(ctx context.Context, actor Actor, project uuid.UUID, source domain.ReferenceSource, ready bool) error {
	if ready {
		return domain.ErrReferenceUnavailable
	}
	if source.UploadSessionID == "" {
		return nil
	}
	id, err := uuid.Parse(source.UploadSessionID)
	if err != nil || source.UploadSessionID != source.UploadAttemptID || owners.Media == nil {
		return domain.ErrReferenceUnavailable
	}
	found, err := owners.Media.HasUploadAttempt(ctx, project, actor.ID, id)
	if err != nil {
		return err
	}
	if !found {
		return domain.ErrReferenceUnavailable
	}
	return nil
}

func (owners DraftSources) checkSubject(ctx context.Context, actor Actor, project uuid.UUID, source domain.ReferenceSource, ready bool) error {
	expected, err := owners.expectedSubject(ctx, actor, project, source)
	if err != nil {
		return err
	}
	if expected.Description != source.Description || len(expected.Media) != len(source.Media) {
		return domain.ErrReferenceUnavailable
	}
	for i, media := range expected.Media {
		if media != source.Media[i] {
			return domain.ErrReferenceUnavailable
		}
		if media.BindingID == "" {
			err = owners.checkMedia(ctx, project, media, ready)
		} else {
			if owners.Subjects == nil {
				return domain.ErrReferenceUnavailable
			}
			err = owners.Subjects.ValidateBinding(ctx, actor, project, media, ready)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (owners DraftSources) expectedSubject(ctx context.Context, actor Actor, project uuid.UUID, source domain.ReferenceSource) (domain.ReferenceSource, error) {
	if source.Kind == "canvas_subject" {
		canvasOwner, ok := owners.Subjects.(CanvasSubjectSources)
		if !ok {
			return domain.ReferenceSource{}, domain.ErrReferenceUnavailable
		}
		return canvasOwner.ResolveCanvasSubject(ctx, actor, project, source.SourceID, source.SourceVersion)
	}
	if owners.Subjects != nil {
		expected, found, err := owners.Subjects.ResolveSubject(ctx, actor, project, source.SourceID, source.SourceVersion)
		if err != nil || found {
			return expected, err
		}
	}
	for _, media := range source.Media {
		if media.BindingID != "" {
			return domain.ReferenceSource{}, domain.ErrReferenceUnavailable
		}
	}
	entry, entryErr := uuid.Parse(source.SourceID)
	version, versionErr := uuid.Parse(source.SourceVersion)
	if entryErr != nil || versionErr != nil || owners.LegacySubject == nil {
		return domain.ReferenceSource{}, domain.ErrReferenceUnavailable
	}
	description, media, err := owners.LegacySubject(ctx, project, entry, version)
	return domain.ReferenceSource{Description: description, Media: media}, err
}

func (owners DraftSources) checkMedia(ctx context.Context, project uuid.UUID, source domain.SourceMedia, ready bool) error {
	id, err := uuid.Parse(source.SourceID)
	if err != nil {
		return domain.ErrReferenceUnavailable
	}
	version, err := strconv.ParseInt(source.SourceVersion, 10, 64)
	if err != nil || version < 1 || owners.Media == nil {
		return domain.ErrReferenceUnavailable
	}
	return owners.Media.LockReference(ctx, project, id, version, source.MediaKind, ready)
}
