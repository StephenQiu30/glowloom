package workspace

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ProjectKnowledge binds project evidence to the requesting member's live session.
type ProjectKnowledge struct{ db *gorm.DB }

// NewProjectKnowledge wires session-authorized evidence reads to the project database.
func NewProjectKnowledge(db *gorm.DB) *ProjectKnowledge { return &ProjectKnowledge{db: db} }

func (s *ProjectKnowledge) read(ctx context.Context, actor identity.Principal, project uuid.UUID, fetch func(*gorm.DB) (evidence.Result, error)) (evidence.Result, error) {
	var result evidence.Result
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := scopewire.ProvideProjectContentAccess(tx).Authorize(ctx, actor, project, false); err != nil {
			return err
		}
		var err error
		result, err = fetch(tx)
		return err
	})
	if err != nil {
		return evidence.Result{}, err
	}
	return result, nil
}

// Search retrieves current evidence without sending project text to a model.
func (s *ProjectKnowledge) Search(ctx context.Context, actor identity.Principal, project uuid.UUID, q evidence.Query) (evidence.Result, error) {
	return s.read(ctx, actor, project, func(tx *gorm.DB) (evidence.Result, error) {
		return evidencepg.SearchWithScriptIndex(ctx, tx, actor.ID, actor.OrgID, project, q)
	})
}

// ResolveCitation returns text only for the exact version cited by the caller.
func (s *ProjectKnowledge) ResolveCitation(ctx context.Context, actor identity.Principal, project uuid.UUID, ref evidence.Reference) (evidence.Result, error) {
	if ref.Version == "" {
		return evidence.Result{}, evidence.ErrInvalid
	}
	return s.read(ctx, actor, project, func(tx *gorm.DB) (evidence.Result, error) {
		return evidencepg.Read(tx, project, ref)
	})
}
