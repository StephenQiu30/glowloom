// Package script wires script sources, imports, and project authority.
package script

import (
	"time"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"

	"gorm.io/gorm"

	scriptobjects "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/objects"
	pgscript "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	scriptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	mediaobjects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
)

var characterReferences func(*gorm.DB) scriptapp.CharacterReferences

// BindCharacterReferences installs bible character lookup. Script does not import the bible assembler.
func BindCharacterReferences(fn func(*gorm.DB) scriptapp.CharacterReferences) {
	characterReferences = fn
}

// ProvideScriptSourceStore assembles script sources and their reference dependencies.
func ProvideScriptSourceStore(database *gorm.DB) *pgscript.SourceStore {
	if characterReferences == nil {
		panic("script character references are not bound")
	}
	return pgscript.NewSourceStoreWithCharacters(database, ProvideScriptProjectAccess, characterReferences).WithPublicationAuthorization(ProvideSourcePublicationAuthorization)
}

// ProvideScriptProjectAccess adapts project authority for scripts.
func ProvideScriptProjectAccess(tx *gorm.DB) scriptapp.ProjectAccess {
	return ProjectAccess(scopewire.ProvideProjectContentAccess(tx))
}

// ProvideScriptImportStore assembles script import storage.
func ProvideScriptImportStore(database *gorm.DB) *pgscript.ImportStore {
	return pgscript.NewImportStoreWithWorkerAccess(database, ProvideScriptProjectAccess, provideScriptWorkerAccess, func(tx *gorm.DB) scriptapp.SourceAssetReader {
		// Admission freezes media facts in this transaction, without object I/O.
		return documentSources{sources: mediaapp.NewRoutedDocumentSources(pgmedia.NewScopedDocumentSourceStore(tx, mediawire.NewMediaScopeAccess), nil)}
	})
}

// Services are the script HTTP handlers composed for one process.
type Services struct {
	Inventory   *scriptapp.InventoryService
	Quality     scriptapp.QualityReader
	Occurrences scriptapp.OccurrenceOwner
	Sources     *scriptapp.SourceService
	Recovery    *scriptapp.SourceRecovery
	Episodes    *scriptapp.EpisodeService
	History     *scriptapp.HistoryService
	Adopt       *scriptapp.AdoptService
	Imports     *scriptapp.ImportService
}

// ProvideServicesWithObjects binds script publication to formal fixed locations.
func ProvideServicesWithObjects(database *gorm.DB, registry *objectstorage.Registry) Services {
	return ProvideReviewedServices(database, registry, nil)
}

// ProvideReviewedServices binds the script owner to the same transaction as the production reader.
func ProvideReviewedServices(database *gorm.DB, registry *objectstorage.Registry, impact pgscript.EditionImpact) Services {
	store := ProvideScriptSourceStore(database).WithObjectLocations(ProvideScriptObjectLocations).WithEditionImpact(impact)
	objects := scriptobjects.NewRoutedStorage(registry, pgmedia.NewStorageRoutes(database))
	sources := scriptapp.NewSourceService(store, objects, time.Now)
	// Recovery joins the same synchronous I/O owner before unpublished cleanup.
	episodes := scriptapp.NewEpisodeService(store, sources, time.Now)
	history := scriptapp.NewHistoryService(store, sources)
	return Services{Inventory: scriptapp.NewInventoryService(sources, episodes, history, store), Quality: store, Occurrences: store, Sources: sources, Recovery: scriptapp.NewSourceRecovery(store, sources, time.Now), Episodes: episodes, History: history, Adopt: scriptapp.NewAdoptService(store, time.Now), Imports: scriptapp.NewImportService(ProvideScriptImportStore(database), time.Now)}
}

// ProvideScriptImportWorkerWithObjects shares exact source/history location ownership.
func ProvideScriptImportWorkerWithObjects(database *gorm.DB, registry *objectstorage.Registry, extractor scriptapp.SourceExtractor) (*scriptapp.ImportWorker, *pgscript.ImportStore) {
	store := ProvideScriptImportStore(database)
	objects := scriptobjects.NewRoutedStorage(registry, pgmedia.NewStorageRoutes(database))
	services := ProvideServicesWithObjects(database, registry)
	publication := func(authority scriptapp.ImportAuthority) *scriptapp.SourceService {
		sourceStore := pgscript.NewImportSourceStore(database, provideScriptWorkerAccess, authority)
		sourceStore = sourceStore.WithObjectLocations(ProvideScriptObjectLocations).WithPublicationAuthorization(ProvideSourcePublicationAuthorization)
		return scriptapp.NewSourceServiceSharingIO(sourceStore, objects, time.Now, services.Sources)
	}
	recoveryStore := pgscript.NewImportRecoveryStore(database, provideScriptWorkerAccess)
	recoveryStore = recoveryStore.WithObjectLocations(ProvideScriptObjectLocations).WithPublicationAuthorization(ProvideSourcePublicationAuthorization)
	recovery := scriptapp.NewSourceRecovery(recoveryStore, services.Sources, time.Now)
	// One worker owns extraction and publication I/O until the synchronous
	// publication call and its durable exit proof both finish. Recovery runs
	// after that join and checks the source owner's persistent I/O facts.
	documents := documentSources{sources: mediaapp.NewRoutedDocumentSources(pgmedia.NewScopedDocumentSourceStore(database, mediawire.NewMediaWorkerScopeAccess), mediaobjects.NewRoutedReadObjects(registry))}
	worker := scriptapp.NewImportWorker(store, documents, extractor, publication, recovery, time.Now)
	return worker, store
}

func provideScriptWorkerAccess(tx *gorm.DB) scriptapp.ProjectAccess {
	return ProjectAccess(scopewire.ProvideWorkerProjectContentAccess(tx))
}
