package workspace

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ProjectKnowledge binds project evidence to the requesting member's live session.
type ProjectKnowledge struct{ db *gorm.DB }

// NewProjectKnowledge wires session-authorized evidence reads to the project database.
func NewProjectKnowledge(db *gorm.DB) *ProjectKnowledge { return &ProjectKnowledge{db: db} }

func withProjectKnowledge[T any](ctx context.Context, db *gorm.DB, actor identity.Principal, project uuid.UUID, write bool, fetch func(*gorm.DB) (T, error)) (T, error) {
	var result T
	err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := scopewire.ProvideProjectContentAccess(tx).Authorize(ctx, actor, project, write); err != nil {
			return err
		}
		var err error
		result, err = fetch(tx)
		return err
	})
	if err != nil {
		var zero T
		return zero, err
	}
	return result, nil
}

// Search retrieves current evidence without sending project text to a model.
func (s *ProjectKnowledge) Search(ctx context.Context, actor identity.Principal, project uuid.UUID, q evidence.Query) (evidence.Result, error) {
	return withProjectKnowledge(ctx, s.db, actor, project, false, func(tx *gorm.DB) (evidence.Result, error) {
		return evidencepg.SearchWithScriptIndex(ctx, tx, actor.ID, actor.OrgID, project, q)
	})
}

// ResolveCitation returns text only for the exact version cited by the caller.
func (s *ProjectKnowledge) ResolveCitation(ctx context.Context, actor identity.Principal, project uuid.UUID, ref evidence.Reference) (evidence.Result, error) {
	if ref.Version == "" {
		return evidence.Result{}, evidence.ErrInvalid
	}
	return withProjectKnowledge(ctx, s.db, actor, project, false, func(tx *gorm.DB) (evidence.Result, error) {
		return evidencepg.Read(tx, project, ref)
	})
}

// ListTextSources restricts processing failure details to editors in the maintenance view.
func (s *ProjectKnowledge) ListTextSources(ctx context.Context, actor identity.Principal, project uuid.UUID, filter evidence.TextFilter, maintenance bool) (evidence.TextPage, error) {
	return withProjectKnowledge(ctx, s.db, actor, project, maintenance, func(tx *gorm.DB) (evidence.TextPage, error) {
		page, err := mediawire.NewEvidenceTextSources(tx).ListTextSources(ctx, actor.OrgID, project, filter)
		if !maintenance {
			for i := range page.Items {
				page.Items[i].Failure = ""
			}
		}
		return page, err
	})
}

// RegisterTextSource records a candidate from the project's authorized text asset.
func (s *ProjectKnowledge) RegisterTextSource(ctx context.Context, actor identity.Principal, project, key uuid.UUID, in evidence.RegisterText) (evidence.TextSource, error) {
	return withProjectKnowledge(ctx, s.db, actor, project, true, func(tx *gorm.DB) (evidence.TextSource, error) {
		return mediawire.NewEvidenceTextSources(tx).RegisterTextSource(ctx, actor.OrgID, project, actor.ID, key, in)
	})
}

// ChangeTextSource submits a revision-checked edit within the editor's live project transaction.
func (s *ProjectKnowledge) ChangeTextSource(ctx context.Context, actor identity.Principal, project, key, id uuid.UUID, action string, in evidence.TextTransition) (evidence.TextSource, error) {
	return withProjectKnowledge(ctx, s.db, actor, project, true, func(tx *gorm.DB) (evidence.TextSource, error) {
		return mediawire.NewEvidenceTextSources(tx).ChangeTextSource(ctx, actor.OrgID, project, actor.ID, key, id, action, in)
	})
}
