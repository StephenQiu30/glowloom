package media

import (
	"fmt"

	"gorm.io/gorm"

	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	pgtool "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/videodepth"
	toolapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
)

func provideMediaToolSourceWithAccess(tx *gorm.DB, scopes pgmedia.ScopeAccessFactory, owner ...pgcanvas.ProductionReader) toolapp.SavedMediaSourceReader {
	return canvasapp.NewSavedMediaSourceReader(pgcanvas.NewScopedStore(tx,
		func(mediaTx *gorm.DB) canvasapp.MediaReader {
			return LegacyAssetReader(mediaapp.NewAssetQuery(pgmedia.NewScopedStore(mediaTx, scopes)))
		}, func(tx *gorm.DB) canvasapp.ProjectAccess { return canvasScopedAccess{ScopeAccess: scopes(tx), tx: tx} }).WithProductionReader(firstCanvasReader(owner)))
}

// ProvideMediaDepthStore retains read, cancellation and exact reconciliation
// while unconfigured inference refuses new creation and retry before writes.
func ProvideMediaDepthStore(database *gorm.DB, enabled bool) *pgtool.DepthStore {
	return ProvideMediaDepthStoreWithAccess(database, enabled, NewMediaScopeAccess)
}

// ProvideMediaDepthStoreWithAccess assembles the depth store with explicit scope access.
func ProvideMediaDepthStoreWithAccess(database *gorm.DB, enabled bool, scopes pgmedia.ScopeAccessFactory, owner ...pgcanvas.ProductionReader) *pgtool.DepthStore {
	var source pgtool.SavedMediaSourceFactory
	if enabled {
		source = func(tx *gorm.DB) toolapp.SavedMediaSourceReader {
			return provideMediaToolSourceWithAccess(tx, scopes, owner...)
		}
	}
	return pgtool.NewDepthStore(database, source,
		func(tx *gorm.DB) toolapp.DepthDerivedMedia {
			return LegacyDerivedMedia(mediaapp.NewDerivedService(pgmedia.NewScopedStore(tx, scopes)))
		})
}

// ProvideRoutedMediaDepthStore freezes physical output identity at admission.
func ProvideRoutedMediaDepthStore(database *gorm.DB, enabled bool, scopes pgmedia.ScopeAccessFactory, owner ...pgcanvas.ProductionReader) *pgtool.DepthStore {
	return ProvideMediaDepthStoreWithAccess(database, enabled, scopes, owner...).WithStorageAdmission(func(tx *gorm.DB) toolapp.ToolStorageLedger {
		return pgmedia.NewStorageRoutes(tx)
	})
}

// ProvideMediaDepthWorker retains one native inference slot while each durable
// attempt opens a separately pinned physical object view.
func ProvideMediaDepthWorker(database *gorm.DB, registry *objectstorage.Registry, cfg config.Config, owner ...pgcanvas.ProductionReader) (*toolapp.DepthWorker, *pgtool.DepthStore, error) {
	if registry == nil {
		return nil, nil, mediaapp.ErrStorageNotReady
	}
	verifier, err := videodepth.NewPreprocessor("ffmpeg", "ffprobe")
	if err != nil {
		return nil, nil, fmt.Errorf("configure video depth verification: %w", err)
	}
	var processor toolapp.DepthProcessor
	if cfg.VideoDepthPythonPath != "" {
		processor, err = videodepth.NewRunner(videodepth.Config{
			PythonPath: cfg.VideoDepthPythonPath, SourceDir: cfg.VideoDepthSourceDir,
			ModelPath: cfg.VideoDepthModelPath, Device: cfg.VideoDepthDevice,
			FFmpegPath: "ffmpeg", FFprobePath: "ffprobe",
		}, mediaflow.FFProber{})
		if err != nil {
			return nil, nil, fmt.Errorf("configure offline video depth inference: %w", err)
		}
	}
	store := ProvideRoutedMediaDepthStore(database, processor != nil, NewMediaWorkerScopeAccess, owner...)
	consumer := toolapp.NewRoutedDepthWorker(store, ToolObjects(database, registry), processor, mediaflow.FFProber{}, mediaflow.FFUploadRenderer{}, verifier)
	return consumer, store, nil
}

func firstCanvasReader(owner []pgcanvas.ProductionReader) pgcanvas.ProductionReader {
	if len(owner) == 0 {
		return nil
	}
	return owner[0]
}
