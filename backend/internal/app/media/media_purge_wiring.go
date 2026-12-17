package media

import (
	"context"
	"fmt"
	"time"

	operationwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/operation"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgbible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/adapter/postgres"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pgscript "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	pgsubject "github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/adapter/postgres"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pgcatalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/postgres"
	pgoperation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/postgres"
	operationapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	mediaobjects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	pgmediatool "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
)

type avatarReferenceOwner interface {
	HasAvatarReference(context.Context, uuid.UUID) (bool, error)
}
type retainedMediaOwner interface {
	HasRetainedMediaReference(context.Context, uuid.UUID) (bool, error)
}
type mediaReferenceOwners struct {
	owners   []mediaapp.LibraryReferences
	avatars  []avatarReferenceOwner
	retained []retainedMediaOwner
}

func (g mediaReferenceOwners) HasMediaReferences(ctx context.Context, actor mediaapp.Actor, project, asset uuid.UUID) (bool, error) {
	used := false
	for _, owner := range g.retained {
		if owner == nil {
			return false, mediaapp.ErrUnavailable
		}
		present, err := owner.HasRetainedMediaReference(ctx, asset)
		if err != nil {
			return false, err
		}
		used = used || present
	}
	for _, owner := range g.avatars {
		if owner == nil {
			return false, mediaapp.ErrUnavailable
		}
		present, err := owner.HasAvatarReference(ctx, asset)
		if err != nil {
			return false, err
		}
		used = used || present
	}
	// A nil project is only supplied after the media store authorized a personal library.
	if project == uuid.Nil {
		if len(g.avatars) != 2 {
			return false, mediaapp.ErrUnavailable
		}
		return used, nil
	}
	// These owners share one current-authority transaction. Check every owner
	// sequentially; a true reference cannot turn another unreadable owner idle.
	for _, owner := range g.owners {
		if owner == nil {
			return false, mediaapp.ErrUnavailable
		}
		present, err := owner.HasMediaReferences(ctx, actor, project, asset)
		if err != nil {
			return false, fmt.Errorf("read installed media reference owner: %w", mediaLibraryProjectError(err))
		}
		used = used || present
	}
	return used, nil
}

func provideMediaReferenceOwners(tx *gorm.DB) mediaapp.LibraryReferences {
	return provideMediaReferenceOwnersWithAccess(tx, scopewire.ProvideProjectContentAccess(tx), NewMediaLibraryProjectAccess, NewMediaScopeAccess, true)
}

func provideIndependentCanvasMediaReferenceOwners(tx *gorm.DB) mediaapp.LibraryReferences {
	return provideMediaReferenceOwnersWithAccess(tx, scopewire.ProvideProjectContentAccess(tx), NewMediaLibraryProjectAccess, NewMediaScopeAccess, false)
}

// The same installed reference owners use the transaction-bound authority of
// their caller. Workers must not inherit request-session factories indirectly
// through Bible, script, or unpublished package reference readers.
func provideMediaReferenceOwnersWithAccess(tx *gorm.DB, access *pgworkspace.ProjectContentAccessStore, project pgmedia.LibraryProjectAccessFactory, scopes pgmedia.ScopeAccessFactory, includeLocalCanvas bool) mediaapp.LibraryReferences {
	owners := []mediaapp.LibraryReferences{
		legacyMediaReference{owner: pgworkspace.NewScopedMediaReferenceGuard(tx, access)},
	}
	if includeLocalCanvas {
		owners = append(owners, legacyMediaReference{owner: pgcanvas.NewScopedMediaReferenceGuard(tx, func(tx *gorm.DB) canvasapp.ProjectAccess { return canvasScopedAccess{ScopeAccess: scopes(tx), tx: tx} })})
	}
	owners = append(owners,
		legacyMediaReference{owner: pgoperation.NewScopedMediaReferenceGuard(tx, func(*gorm.DB) operationapp.ProjectAccess { return operationwire.ContentProjectAccess(access) })},
		bibleReferenceOwner{owner: pgbible.NewMediaReferenceGuard(tx, bibleReferenceAccess{access: access})},
		scriptMediaReference{owner: pgscript.NewMediaReferenceGuard(tx, scriptReferenceAccess{access: access})},
		legacyMediaReference{owner: pgmediatool.NewRetainedMediaReader(tx, LegacyDerivedMedia(mediaapp.NewDerivedService(pgmedia.NewScopedStore(tx, scopes))))},
		mediaPackageReferences{store: pgmedia.NewScopedPackageStore(tx, project, provideMediaLibraryWorkGuards, time.Now, scopes)},
	)
	return mediaReferenceOwners{
		retained: []retainedMediaOwner{pgsubject.NewMediaGuard(tx), pgworkspace.NewStyleMediaGuard(tx), pgcatalog.NewProviderLogoReferences(tx)},
		avatars:  []avatarReferenceOwner{pgidentity.NewAvatarReferences(tx), pgworkspace.NewTeamAvatarReferences(tx)},
		owners:   owners,
	}
}

// ProvideMediaPurgeStore assembles the purge store and reference checks.
func ProvideMediaPurgeStore(database *gorm.DB) *pgmedia.PurgeStore {
	return pgmedia.NewScopedPurgeStore(database, NewMediaLibraryProjectAccess, provideMediaLibraryWorkGuards, provideMediaReferenceOwners, time.Now, NewMediaScopeAccess)
}

// ProvideIndependentCanvasMediaPurgeStore configures purge persistence for Canvas-owned references.
func ProvideIndependentCanvasMediaPurgeStore(database *gorm.DB) *pgmedia.PurgeStore {
	return pgmedia.NewScopedPurgeStore(database, NewMediaLibraryProjectAccess, provideMediaLibraryWorkGuards, provideIndependentCanvasMediaReferenceOwners, time.Now, NewMediaScopeAccess).WithCanvasFence()
}

// NewMediaWorkerReferenceOwners composes retained owners without an initiating request session.
func NewMediaWorkerReferenceOwners(tx *gorm.DB) mediaapp.LibraryReferences {
	return provideMediaReferenceOwnersWithAccess(tx, scopewire.ProvideWorkerProjectContentAccess(tx), NewMediaLibraryWorkerProjectAccess, NewMediaWorkerScopeAccess, true)
}

func newIndependentCanvasMediaWorkerReferenceOwners(tx *gorm.DB) mediaapp.LibraryReferences {
	return provideMediaReferenceOwnersWithAccess(tx, scopewire.ProvideWorkerProjectContentAccess(tx), NewMediaLibraryWorkerProjectAccess, NewMediaWorkerScopeAccess, false)
}

// ProvideMediaPurgeWorkerStore assembles worker-authorized purge storage.
func ProvideMediaPurgeWorkerStore(database *gorm.DB) *pgmedia.PurgeStore {
	return pgmedia.NewScopedPurgeStore(database, NewMediaLibraryWorkerProjectAccess, provideMediaLibraryWorkGuards, NewMediaWorkerReferenceOwners, time.Now, NewMediaWorkerScopeAccess)
}

// NewRoutedMediaPurgeWorker keeps every removal on its saved physical location.
func NewRoutedMediaPurgeWorker(database *gorm.DB, registry *objectstorage.Registry) (*mediaapp.PurgeWorker, *pgmedia.PurgeStore) {
	store := ProvideMediaPurgeWorkerStore(database)
	return mediaapp.NewPurgeWorker(store, mediaobjects.NewRoutedPurgeObjects(registry)), store
}

// NewIndependentCanvasMediaPurgeWorker coordinates Media removal with Canvas purge receipts.
func NewIndependentCanvasMediaPurgeWorker(database *gorm.DB, registry *objectstorage.Registry, canvas mediaapp.PurgeCanvasBoundary) (*mediaapp.PurgeWorker, *pgmedia.PurgeStore) {
	store := pgmedia.NewScopedPurgeStore(database, NewMediaLibraryWorkerProjectAccess, provideMediaLibraryWorkGuards, newIndependentCanvasMediaWorkerReferenceOwners, time.Now, NewMediaWorkerScopeAccess).WithCanvasFence()
	worker := mediaapp.NewPurgeWorker(store, mediaobjects.NewRoutedPurgeObjects(registry)).WithCanvasFence(store, canvas)
	return worker, store
}
