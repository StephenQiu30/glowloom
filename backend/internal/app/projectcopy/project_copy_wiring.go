package projectcopy

import (
	"context"
	"time"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	workspacewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/workspace"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacedomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	pgbilling "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/adapter/postgres"
	billingapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediaobjects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
)

// copiedCanvasMedia binds private target references to one frozen copying job.
// Ordinary media queries continue to reject unpublished target projects.
type copiedCanvasMedia struct {
	store   *pgmedia.ProjectCopyStore
	binding mediaapp.ProjectCopyBinding
}

func (r copiedCanvasMedia) Reference(ctx context.Context, actor identityapp.Principal, projectID, assetID uuid.UUID) (mediaapp.AssetSummary, error) {
	if projectID != r.binding.TargetProjectID {
		return mediaapp.AssetSummary{}, mediaapp.ErrNotFound
	}
	return r.store.ReferenceCopiedAsset(ctx, mediawire.Actor(actor), r.binding, assetID)
}

// ProvideProjectCopyStore assembles request-authorized project copy storage.
func ProvideProjectCopyStore(database *gorm.DB) *pgworkspace.ProjectCopyStore {
	return ProvideProjectCopyStoreWithAccess(database, mediawire.NewMediaScopeAccess)
}

// ProvideProjectCopyStoreWithAccess assembles project copy storage with explicit scope access.
func ProvideProjectCopyStoreWithAccess(database *gorm.DB, scopes pgmedia.ScopeAccessFactory) *pgworkspace.ProjectCopyStore {
	return provideProjectCopyStore(database, scopes, false)
}

// ProvideProjectCopyStoreWithObjects freezes media and script output destinations.
func ProvideProjectCopyStoreWithObjects(database *gorm.DB, scopes pgmedia.ScopeAccessFactory, owner ...pgcanvas.CopyOwner) *pgworkspace.ProjectCopyStore {
	return provideProjectCopyStore(database, scopes, true, owner...)
}

func provideProjectCopyStore(database *gorm.DB, scopes pgmedia.ScopeAccessFactory, routed bool, owner ...pgcanvas.CopyOwner) *pgworkspace.ProjectCopyStore {
	newMediaStore := pgmedia.NewScopedProjectCopyStore
	if routed {
		newMediaStore = mediawire.NewRoutedProjectCopyStore
	}
	return pgworkspace.NewScopedProjectCopyStoreWithBible(database, scopewire.ProvideRequestScopeAccess, provideCopyWorkerScopeAccess, workspacewire.ProvideProjectWorkGuard,
		func(tx *gorm.DB) workspaceapp.ProjectCopyOwners {
			media := newMediaStore(tx, scopes)
			canvas := pgcanvas.NewScopedProjectCopyStore(tx,
				func(mediaTx *gorm.DB) canvasapp.MediaReader {
					return mediawire.LegacyAssetReader(mediaapp.NewAssetQuery(pgmedia.NewScopedStore(mediaTx, scopes)))
				},
				func(mediaTx *gorm.DB, binding canvasapp.ProjectCopyBinding) canvasapp.MediaReader {
					return copiedCanvasMedia{store: pgmedia.NewScopedProjectCopyStore(mediaTx, scopes), binding: mediaapp.ProjectCopyBinding{
						JobID: binding.JobID, OrgID: binding.OrgID, SourceProjectID: binding.SourceProjectID, TargetProjectID: binding.TargetProjectID,
					}}
				}, func(tx *gorm.DB) canvasapp.ProjectAccess {
					return mediawire.NewCanvasProjectAccessWithScope(tx, scopes(tx))
				}).WithSubjectSources(subjectwire.NewCanvasCopySources)
			if len(owner) > 0 {
				canvas.WithCopyOwner(owner[0])
			}
			return workspaceapp.ProjectCopyOwners{Media: media, Canvas: canvas, Budget: pgbilling.NewScopedStore(tx, func(db *gorm.DB) billingapp.ProjectAccess { return copyBudgetAccess{scopes(db)} }), Cover: projectCopyCoverOwner{tx: tx, scopes: scopes}}
		}, func(tx *gorm.DB, authority workspaceapp.ProjectCopyAuthority) workspaceapp.ProjectCopyScriptOwner {
			store := provideScriptProjectCopyStore(tx, authority)
			if routed {
				store = withScriptCopyLocations(store)
			}
			return projectCopyScriptOwner{store: store}
		}, func(tx *gorm.DB, authority workspaceapp.ProjectCopyAuthority, mediaSnapshot mediaapp.ProjectCopySnapshot) workspaceapp.ProjectCopyBibleOwner {
			return projectCopyBibleOwner{store: provideBibleProjectCopyStore(tx, authority, mediaSnapshot)}
		})
}

type copyBudgetAccess struct{ access mediaapp.ScopeAccess }

func (a copyBudgetAccess) AuthorizeBilling(ctx context.Context, actor identityapp.Principal, project uuid.UUID, _ bool) error {
	return a.access.AuthorizeCopyTarget(ctx, mediawire.Actor(actor), project)
}

// ProvideProjectCopyWorker routes every owned private object by its frozen location.
func ProvideProjectCopyWorker(database *gorm.DB, registry *objectstorage.Registry, owner ...pgcanvas.CopyOwner) (*workspaceapp.ProjectCopyWorker, *pgworkspace.ProjectCopyStore) {
	store := ProvideProjectCopyStoreWithObjects(database, mediawire.NewMediaWorkerScopeAccess, owner...)
	transfer := func(job workspacedomain.ProjectCopyJob, worker uuid.UUID, cleanup bool) *mediaapp.ProjectCopyTransfer {
		return mediaapp.NewRoutedProjectCopyTransfer(pgworkspace.NewProjectCopyMediaObjects(store, job.ID, worker, cleanup), mediaobjects.NewRoutedCopyObjects(registry, pgmedia.NewStorageRoutes(database)), "")
	}
	return workspaceapp.NewProjectCopyWorkerWithBible(store, transfer, provideRoutedProjectCopyScriptTransfer(database, registry), provideProjectCopyBibleTransfer(database, registry), time.Now), store
}
