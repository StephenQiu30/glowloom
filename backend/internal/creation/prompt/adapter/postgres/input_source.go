package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

// ReadQuoteInput locks the exact saved input and any canvas result target.
func (s *DraftStore) ReadQuoteInput(ctx context.Context, a application.Actor, p uuid.UUID, source domain.InputSource) (application.InputSnapshot, error) {
	return s.readInput(ctx, a, p, source, application.MatchCanvasRevision)
}

// ReadConfirmationInput locks the current draft and permits layout-only changes.
func (s *DraftStore) ReadConfirmationInput(ctx context.Context, a application.Actor, p uuid.UUID, source domain.InputSource) (domain.Draft, error) {
	input, err := s.readInput(ctx, a, p, source, application.MatchInputRevision)
	return input.Draft, err
}

func (s *DraftStore) readInput(ctx context.Context, a application.Actor, p uuid.UUID, source domain.InputSource, revision application.CanvasRevisionPolicy) (application.InputSnapshot, error) {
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
			input, err := canvas.ReadCanvasInput(ctx, p, source, revision)
			out.Draft = input.Draft
			if err != nil {
				return err
			}
			out.TargetContentVersion = &input.ContentVersion
			if err := s.resolveGraphSubjectPins(ctx, tx, a, p, input.SubjectReferences, &out.Draft); err != nil {
				return err
			}
		}
		return s.sources(tx).Validate(ctx, a, p, out.Draft, true)
	})
	return out, err
}

// AuthorizeInputOwner ignores content readiness so unresolved submissions remain discoverable after edits.
func (s *DraftStore) AuthorizeInputOwner(ctx context.Context, a application.Actor, p uuid.UUID, owner domain.InputOwner) error {
	if !owner.Valid() {
		return domain.ErrInvalidDraft
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorize(ctx, tx, a, p, true); err != nil {
			return err
		}
		if owner.Kind != "prompt_draft" {
			canvas := s.canvas(tx)
			if canvas == nil {
				return errUnavailable
			}
			return canvas.CheckCanvasInputOwner(ctx, p, owner)
		}
		var found int
		result := tx.Table("workspace.prompt_draft").
			Select("1").
			Where("id = ? AND project_id = ? AND actor_id = ?", owner.DraftID, p, a.ID).
			Clauses(clause.Locking{Strength: clause.LockingStrengthShare}).
			Scan(&found)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return application.ErrDraftNotFound
		}
		return nil
	})
}
