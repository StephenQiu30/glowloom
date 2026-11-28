package operation_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/codex"
	pgoperation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/staging"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	mediaobjects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

func TestM1StagedIngestPrivateImageCreatesOneCandidate(t *testing.T) {
	receiptTestObjects(t)
	database := operationStoreDB(t)
	identity, store := seedDispatchCall(t, database, true)
	freezeReceiptFixtureModel(t, database, identity)
	businessPinOperation(t, database, identity)
	receipts := application.NewRoutedProviderStageService(staging.NewRoutedFactory(businessStorageRegistry(t), pgmedia.NewStorageRoutes(database)), store)
	launch := &codexTestLauncher{t: t, behavior: "success"}
	adapter, err := codex.New(store, launch, receipts, codex.Config{WorkRoot: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	result, err := adapter.Submit(t.Context(), application.ProviderImageInput{Identity: identity, Model: "fixture-model", Prompt: "生成测试图片"})
	if err != nil || result.Receipt == nil {
		t.Fatalf("stage image: %v", err)
	}
	// The fixture enters ingesting directly to exercise media ingestion. This does
	// not validate synchronous cost gating or authorize a real paid model call.
	if err := database.Exec(`UPDATE operation.operation SET status='ingesting' WHERE id=?::uuid`, identity.OperationID.String()).Error; err != nil {
		t.Fatal(err)
	}
	writeFailure := errors.New("fixture operation output write interruption")
	operations := &stagedOutputWriter{failure: writeFailure}
	repo := pgmedia.NewScopedIngestRepository(database, app.NewMediaWorkerScopeAccess, operations)
	source := &stagedReadFence{ProviderStageService: receipts}
	service := mediaapp.NewRoutedStagedIngestService(repo, staging.NewIngestReader(source), mediaflow.FFProber{}, mediaflow.FFRenderer{}, mediaobjects.NewGeneratedObjects(businessStorageRegistry(t), pgmedia.NewStorageRoutes(database)), pgmedia.NewStorageRoutes(database))
	var input mediaapp.IngestInput
	payload, err := json.Marshal(map[string]any{"operation_id": identity.OperationID.String(), "seq_no": 1, "url": "", "receipt": result.Receipt})
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(payload, &input); err != nil {
		t.Fatal(err)
	}
	wireReceipt := input.Receipt
	if _, err := service.Ingest(t.Context(), input); !errors.Is(err, writeFailure) {
		t.Fatal("injected output write failure lost", err)
	}
	var count int64
	if err := database.Raw(`SELECT COUNT(*) FROM media.media_asset WHERE source_operation_id=?`, identity.OperationID).Scan(&count).Error; err != nil || count != 0 {
		t.Fatal("output write failure did not roll back the media asset", count, err)
	}
	operations.failure = nil
	first, err := service.Ingest(t.Context(), input)
	if err != nil {
		t.Fatal(err)
	}
	source.unavailable = true
	second, err := service.Ingest(t.Context(), input)
	if err != nil {
		t.Fatal(err)
	}
	if first.ObjectLocation == nil || second.ObjectLocation == nil || first.ObjectLocation.ID != second.ObjectLocation.ID || first.ObjectLocation.Ref != second.ObjectLocation.Ref {
		t.Fatal("candidate replay changed physical identity", first, second)
	}
	// Ledger state and fact pointers are refreshed during readback. Replay must
	// preserve the complete immutable output and the same saved location identity.
	first.ObjectLocation, second.ObjectLocation = nil, nil
	if first != second {
		t.Fatal("candidate replay changed immutable output", first, second)
	}
	if err := database.Raw(`SELECT COUNT(*) FROM operation.operation_output WHERE operation_id=?::uuid`, identity.OperationID.String()).Scan(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatal("duplicate candidate created")
	}
	var asset struct {
		ProjectID                uuid.UUID
		Status, ModerationStatus string
		Count                    int64
	}
	if err := database.Raw(`SELECT project_id,status,moderation_status,COUNT(*) OVER() AS count FROM media.media_asset WHERE source_operation_id=?::uuid`, identity.OperationID.String()).Scan(&asset).Error; err != nil {
		t.Fatal(err)
	}
	if asset.ProjectID != identity.ProjectID || asset.Count != 1 || asset.Status != "processing" || asset.ModerationStatus != "pending" {
		t.Fatalf("staging bypassed review or project ownership: %+v", asset)
	}
	changed := *result.Receipt
	changed.Identity.ProjectID = uuid.New()
	changedPayload := receiptPayload(t, changed)
	input.Receipt = &changedPayload
	if _, err := service.Ingest(t.Context(), input); !errors.Is(err, mediaapp.ErrInvalidIngest) || !errors.Is(err, application.ErrProviderCallConflict) {
		t.Fatal("cross-project receipt rejection lost its error chain", err)
	}
	changed = *result.Receipt
	changed.ManifestSHA256 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	changedPayload = receiptPayload(t, changed)
	if _, err := service.Ingest(t.Context(), input); !errors.Is(err, mediaapp.ErrInvalidIngest) || !errors.Is(err, application.ErrProviderCallConflict) {
		t.Fatal("wrong manifest rejection lost its error chain", err)
	}
	input.Receipt = wireReceipt
	input.URL = "https://invalid.example/arbitrary"
	if _, err := service.Ingest(t.Context(), input); err == nil {
		t.Fatal("both URL and staged receipt accepted")
	}
	if launch.starts != 1 {
		t.Fatal("media retry generated another image")
	}
}

type stagedReadFence struct {
	*application.ProviderStageService
	unavailable bool
}

func (r *stagedReadFence) ReadImage(ctx context.Context, receipt application.ProviderReceipt) (application.ProviderReceiptOutput, []byte, error) {
	if r.unavailable {
		return application.ProviderReceiptOutput{}, nil, errors.New("fixture staging bytes are no longer available")
	}
	return r.ProviderStageService.ReadImage(ctx, receipt)
}

type stagedOutputWriter struct {
	pgoperation.GeneratedMediaPersistence
	failure error
}

func (r *stagedOutputWriter) InsertMediaOutput(tx *gorm.DB, id, projectID, operationID, assetID uuid.UUID, seq int) error {
	if r.failure != nil {
		var present bool
		if err := tx.Raw(`SELECT EXISTS (SELECT 1 FROM media.media_asset WHERE id=? AND project_id=?)`, assetID, projectID).Scan(&present).Error; err != nil {
			return err
		}
		if !present {
			return errors.New("fixture operation output writer cannot see its uncommitted media asset")
		}
		return r.failure
	}
	return r.GeneratedMediaPersistence.InsertMediaOutput(tx, id, projectID, operationID, assetID, seq)
}
