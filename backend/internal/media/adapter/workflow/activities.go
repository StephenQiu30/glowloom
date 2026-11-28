package workflow

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	mediaobjects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
)

// IngestInput is the JSON request used by OperationWorkflow.
type IngestInput = application.IngestInput

// IngestOutput is the durable candidate returned to OperationWorkflow.
type IngestOutput = application.IngestOutput

// RecordModerationInput is the media owner's final moderation command.
type RecordModerationInput = application.RecordModerationInput

// RecordModerationOutput is the media owner's accepted moderation result.
type RecordModerationOutput = application.RecordModerationOutput

// Activities adapts the media application service to the media task queue.
type Activities struct {
	ingest *application.IngestService
	staged *application.IngestService
	repo   *pgmedia.IngestRepository
}

// Ingest downloads, validates, stores, and records one provider result.
func (a *Activities) Ingest(ctx context.Context, input IngestInput) (IngestOutput, error) {
	if a == nil || a.ingest == nil {
		return IngestOutput{}, application.ErrStorageNotReady
	}
	service := a.ingest
	if input.Receipt != nil && a.staged != nil {
		service = a.staged
	}
	return service.Ingest(ctx, input)
}

// IngestFailureCode classifies permanent media failures for operation settlement.
// Empty means the durable step can retry.
func IngestFailureCode(err error) string {
	switch {
	case errors.Is(err, ErrUnsafeResultURL), errors.Is(err, ErrResultTooLarge), errors.Is(err, application.ErrInvalidIngest):
		return "provider_result_invalid"
	case errors.Is(err, ErrResultExpired):
		return "result_expired"
	case errors.Is(err, ErrUnsupportedMedia):
		return "unsupported_media"
	default:
		return ""
	}
}

// RecordModeration applies a final moderation decision to the candidate and
// its asset in one database transaction.
func (a *Activities) RecordModeration(ctx context.Context, input RecordModerationInput) (RecordModerationOutput, error) {
	opID, opErr := uuid.Parse(input.OperationID)
	outputID, outputErr := uuid.Parse(input.OutputID)
	if opErr != nil || outputErr != nil {
		return RecordModerationOutput{}, pgmedia.ErrOutputConflict
	}
	status := input.Status
	if err := a.repo.RecordModeration(ctx, opID, outputID, status, input.Reason); err != nil {
		return RecordModerationOutput{}, err
	}
	return RecordModerationOutput{Status: input.Status}, nil
}

// NewRoutedScopedActivitiesWithStaging uses operation-owned locations for both URL and receipt inputs.
func NewRoutedScopedActivitiesWithStaging(db *gorm.DB, registry *objectstorage.Registry, policy DownloadPolicy, source application.StagedSource, scopes pgmedia.ScopeAccessFactory, operations pgmedia.GeneratedMediaOperations) (*Activities, error) {
	if db == nil || registry == nil || source == nil || operations == nil {
		return nil, fmt.Errorf("configure routed media activities: %w", application.ErrUnavailable)
	}
	downloader, err := NewSecureDownloader(policy)
	if err != nil {
		return nil, err
	}
	repo := pgmedia.NewScopedIngestRepository(db, scopes, operations)
	routes := pgmedia.NewStorageRoutes(db)
	objects := mediaobjects.NewGeneratedObjects(registry, routes)
	return &Activities{repo: repo, ingest: application.NewRoutedIngestService(repo, downloader, FFProber{}, FFRenderer{}, objects, routes), staged: application.NewRoutedStagedIngestService(repo, source, FFProber{}, FFRenderer{}, objects, routes)}, nil
}
