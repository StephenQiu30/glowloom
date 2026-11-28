package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

// ReadInput retains owner locks through the caller's transaction; confirm permits layout-only changes.
func (s *DraftStore) ReadInput(ctx context.Context, a application.Actor, p uuid.UUID, source domain.InputSource, confirm bool) (application.InputSnapshot, error) {
	var out application.InputSnapshot
	if !source.Valid() {
		return out, domain.ErrInvalidDraft
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorize(ctx, tx, a, p, true); err != nil {
			return err
		}
		if source.Kind == "prompt_draft" {
			saved, err := readDraft(tx, a.ID, p, source.DraftID)
			if err != nil {
				return err
			}
			if saved.Revision != source.Revision {
				return domain.ErrInputStale
			}
			out.Draft = saved.Draft
		} else {
			canvas := s.canvas(tx)
			if canvas == nil {
				return errUnavailable
			}
			input, err := canvas.ReadCanvasInput(ctx, p, source, confirm)
			out.Draft = input.Draft
			if err != nil {
				return err
			}
			out.TargetContentVersion = &input.ContentVersion
			if err := s.resolveGraphSubjectPins(ctx, tx, a, p, input.SubjectReferences, &out.Draft); err != nil {
				return err
			}
		}
		return ValidateDraftSources(tx, a, p, out.Draft, true, s.sources(tx))
	})
	return out, err
}

// AuthorizeOwner ignores content readiness so unresolved submissions remain discoverable after edits.
func (s *DraftStore) AuthorizeOwner(ctx context.Context, a application.Actor, p uuid.UUID, source domain.InputSource) error {
	if !source.Valid() {
		return domain.ErrInvalidDraft
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorize(ctx, tx, a, p, true); err != nil {
			return err
		}
		if source.Kind != "prompt_draft" {
			canvas := s.canvas(tx)
			if canvas == nil {
				return errUnavailable
			}
			return canvas.CheckCanvasInputOwner(ctx, p, source)
		}
		var found int
		result := tx.Raw(`SELECT 1 FROM workspace.prompt_draft WHERE id=? AND project_id=? AND actor_id=? FOR SHARE`, source.DraftID, p, a.ID).Scan(&found)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return application.ErrDraftNotFound
		}
		return nil
	})
}
