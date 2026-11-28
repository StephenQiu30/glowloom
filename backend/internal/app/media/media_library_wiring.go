package media

import (
	"context"
	"errors"

	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"

	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"

	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"

	workspacedomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"

	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"

	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

// mediaLibraryProjectAccess retains workspace's project lock in the library
// owner's transaction and converts only facts declared by the media port.
type mediaLibraryProjectAccess struct {
	store *pgworkspace.ProjectContentAccessStore
}

// mediaLibraryWorkGuards retains every installed owner's transaction-bound
// admission check; an unreadable owner never becomes an idle project.
type mediaLibraryWorkGuards struct {
	guard workspaceapp.ProjectWorkGuard
}

var projectWorkGuard func(*gorm.DB) workspaceapp.ProjectWorkGuard

// BindProjectWorkGuard installs the workspace owner list. Media does not import that assembler.
func BindProjectWorkGuard(fn func(*gorm.DB) workspaceapp.ProjectWorkGuard) {
	projectWorkGuard = fn
}

func boundProjectWorkGuard(tx *gorm.DB) workspaceapp.ProjectWorkGuard {
	if projectWorkGuard == nil {
		panic("media project work guard is not bound")
	}
	return projectWorkGuard(tx)
}

func provideMediaLibraryWorkGuards(tx *gorm.DB) mediaapp.LibraryWorkGuards {
	return mediaLibraryWorkGuards{guard: boundProjectWorkGuard(tx)}
}

func (g mediaLibraryWorkGuards) HasInflightProjectWork(ctx context.Context, actor mediaapp.Actor, projectID uuid.UUID) (bool, error) {
	if g.guard == nil {
		return false, mediaapp.ErrUnavailable
	}
	active, err := g.guard.HasInflightWork(ctx, IdentityActor(actor), projectID)
	return active, mediaLibraryProjectError(err)
}

// NewMediaLibraryProjectAccess constructs current request-bound project authorization.
func NewMediaLibraryProjectAccess(tx *gorm.DB) mediaapp.LibraryProjectAccess {
	return mediaLibraryProjectAccess{store: scopewire.ProvideProjectContentAccess(tx)}
}

// NewMediaLibraryWorkerProjectAccess never requires an initiating HTTP session.
func NewMediaLibraryWorkerProjectAccess(tx *gorm.DB) mediaapp.LibraryProjectAccess {
	return mediaLibraryProjectAccess{store: scopewire.ProvideWorkerProjectContentAccess(tx)}
}

func (a mediaLibraryProjectAccess) Authorize(ctx context.Context, actor mediaapp.Actor, projectID uuid.UUID, write bool) (mediaapp.LibraryProjectFacts, error) {
	facts, err := a.store.Authorize(ctx, IdentityActor(actor), projectID, write)
	if err != nil {
		return mediaapp.LibraryProjectFacts{}, mediaLibraryProjectError(err)
	}
	return mediaapp.LibraryProjectFacts{ProjectID: facts.ProjectID, OrgID: facts.OrgID, Revision: facts.Revision}, nil
}

func (a mediaLibraryProjectAccess) TouchContent(ctx context.Context, actor mediaapp.Actor, projectID uuid.UUID, expected int64) (int64, error) {
	revision, err := a.store.TouchContent(ctx, IdentityActor(actor), projectID, expected)
	return revision, mediaLibraryProjectError(err)
}

func mediaLibraryProjectError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, identityapp.ErrSessionInvalid), errors.Is(err, identityapp.ErrForbidden):
		return OwningError(err)
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return err
	case errors.Is(err, workspacesource.ErrScopeNotFound), errors.Is(err, workspacesource.ErrProjectNotFound):
		return errors.Join(mediaapp.ErrNotFound, err)
	case errors.Is(err, workspacedomain.ErrProjectRevisionConflict):
		return errors.Join(mediaapp.ErrLibraryConflict, err)
	case errors.Is(err, workspacedomain.ErrProjectStateConflict):
		return errors.Join(mediaapp.ErrProjectStateConflict, mediadomain.ErrMediaStateConflict, err)
	default:
		return errors.Join(mediaapp.ErrUnavailable, err)
	}
}
