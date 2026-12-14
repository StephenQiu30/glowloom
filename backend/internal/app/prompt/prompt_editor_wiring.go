// Package prompt wires prompt editor access dependencies.
package prompt

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	pgprompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/adapter/postgres"

	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"

	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
)

// ProvideDraftStore binds the source facts to the same transaction as project authorization.
func ProvideDraftStore(db *gorm.DB, subjectSources func(*gorm.DB) promptapp.SubjectSources) *pgprompt.DraftStore {
	return draftStore(db, subjectSources, nil)
}

func draftStore(db *gorm.DB, subjectSources func(*gorm.DB) promptapp.SubjectSources, inputs promptapp.CanvasInputs) *pgprompt.DraftStore {
	return pgprompt.NewDraftStore(db, pgprompt.DraftFactories{
		Access: DraftAccess, Sources: DraftSources(subjectSources),
		CanvasInputs: func(tx *gorm.DB) promptapp.CanvasInputs {
			if inputs != nil {
				return inputs
			}
			return pgcanvas.NewGenerationInputs(tx)
		},
	})
}

// DraftAccess authorizes a prompt draft through the current project content scope.
func DraftAccess(tx *gorm.DB) promptapp.DraftAccess {
	return promptDraftAccess{scopewire.ProvideProjectContentAccess(tx)}
}

type promptDraftAccess struct {
	store interface {
		Authorize(context.Context, identityapp.Principal, uuid.UUID, bool) (workspaceapp.ProjectContentAccess, error)
	}
}

func (a promptDraftAccess) AuthorizeDraft(ctx context.Context, actor promptapp.Actor, project uuid.UUID, write bool) error {
	_, err := a.store.Authorize(ctx, legacyActor(actor), project, write)
	return AccessError(err)
}
