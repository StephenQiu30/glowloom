package operation

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/managed"
	pgoperation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	mediaobjects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	mediapg "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
)

// RoutedIngestStore supplies the execution result and transaction-bound recovery authority.
type RoutedIngestStore interface {
	managed.IngestStore
	AuthorizeOriginalDelivery(*gorm.DB, application.WorkflowControlDelivery) (uuid.UUID, error)
}

type legacyArtifactIngest struct {
	db       *gorm.DB
	registry *objectstorage.Registry
	results  *application.ManagedResults
	scopes   mediapg.ScopeAccessFactory
	store    RoutedIngestStore
}

// NewRoutedIngestActivities assembles the real legacy Media transaction boundary.
// Native Execution must inject its owned publication worker instead of this bridge.
func NewRoutedIngestActivities(db *gorm.DB, registry *objectstorage.Registry, results *application.ManagedResults, scopes mediapg.ScopeAccessFactory, store RoutedIngestStore) *managed.IngestActivities {
	return managed.NewIngestActivities(store, results, &legacyArtifactIngest{db: db, registry: registry, results: results, scopes: scopes, store: store})
}

func (a *legacyArtifactIngest) IngestArtifacts(ctx context.Context, result application.ManagedResult, d *application.WorkflowControlDelivery) error {
	if a.results == nil || a.registry == nil {
		return mediaapp.ErrStorageNotReady
	}
	repo := mediapg.NewScopedIngestRepository(a.db, a.scopes, pgoperation.GeneratedMediaPersistence{})
	if d != nil {
		if a.store == nil {
			return application.ErrInvalidProviderCall
		}
		repo = repo.ForOriginalDelivery(func(tx *gorm.DB, id uuid.UUID) (uuid.UUID, error) {
			if id != d.TargetID {
				return uuid.Nil, application.ErrInvalidWorkflowControl
			}
			return a.store.AuthorizeOriginalDelivery(tx, *d)
		})
	}
	routes := mediapg.NewStorageRoutes(a.db)
	service := mediaapp.NewRoutedStagedIngestService(repo, nil, mediaflow.FFProber{}, mediaflow.FFRenderer{}, mediaobjects.NewGeneratedObjects(a.registry, routes), routes)
	identity := result.Identity
	contents := make([]mediaapp.ArtifactContent, 0, len(result.Artifacts))
	for _, artifact := range result.Artifacts {
		content := mediaapp.ArtifactContent{SizeBytes: artifact.Size, MIMEType: artifact.MIME, SHA256: artifact.SHA256}
		staged := mediaapp.StagedArtifact{ProjectID: identity.ProjectID, ArtifactContent: content, Download: func(ctx context.Context) (*mediaapp.Downloaded, error) {
			data, err := a.results.ReadArtifact(ctx, identity, artifact)
			if err != nil {
				return nil, err
			}
			return generatedTempArtifact(data, artifact.MIME)
		}}
		output, err := service.IngestStaged(ctx, identity.OperationID, artifact.Sequence, staged)
		if err != nil {
			return err
		}
		outputID, err := uuid.Parse(output.OutputID)
		if err != nil {
			return application.ErrProviderCallConflict
		}
		if err := repo.RecordModeration(ctx, identity.OperationID, outputID, mediadomain.ModerationPassed, ""); err != nil {
			return err
		}
		contents = append(contents, content)
	}
	return repo.CompleteGeneratedWork(ctx, identity.OperationID, contents)
}
