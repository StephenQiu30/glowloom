package media_test

import (
	"io"
	"strings"
	"testing"
	"time"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	pgoperation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/postgres"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app"
	objects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	flow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
	editproject "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/editproject"
	pgtool "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/postgres"
	toolflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/workflow"
	tool "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
	tooldomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/domain"
)

func TestProjectArtifactRoutedPostgresAndNativeCOS(t *testing.T) {
	owner, runtime := projectOwnerDB(t), mediaStoreDB(t)
	actor, project := mediaStoreProject(t, owner)
	registry, writes, _ := controlledGeneratedCOS(t)
	routes := pgmedia.NewStorageRoutes(owner)
	if e := routes.RegisterProfiles(t.Context(), []media.StorageProfile{{ID: "cos-frozen", Provider: "cos", Endpoint: "https://controlled-fixture-1250000000.cos.ap-beijing.myqcloud.com", SigningEndpoint: "https://controlled-fixture-1250000000.cos.ap-beijing.myqcloud.com", Region: "ap-beijing", Bucket: "controlled-fixture-1250000000"}}); e != nil {
		t.Fatal(e)
	}
	op := seedIngestOperation(t, owner, actor, project, "image")
	if e := owner.Exec(`INSERT INTO media.storage_work_intent(id,kind,owner_id,work_id,profile_id,bucket,config_revision) VALUES(?,'operation',?,?,'cos-frozen','controlled-fixture-1250000000','controlled-v1')`, uuid.New(), project, op).Error; e != nil {
		t.Fatal(e)
	}
	rr := mediawire.NewStorageCleanupRoutes(runtime)
	repo := pgmedia.NewScopedIngestRepository(runtime, app.NewMediaWorkerScopeAccess, pgoperation.GeneratedMediaPersistence{})
	ingest := media.NewRoutedIngestService(repo, newRoutedIngestFixture(), flow.FFProber{}, flow.FFRenderer{}, objects.NewGeneratedObjects(registry, rr), rr)
	output, e := ingest.Ingest(t.Context(), media.IngestInput{OperationID: op.String(), SeqNo: 1, URL: "synthetic image"})
	if e != nil {
		t.Fatal(e)
	}
	if e = repo.RecordModeration(t.Context(), op, uuid.MustParse(output.OutputID), domain.ModerationPassed, ""); e != nil {
		t.Fatal(e)
	}
	if e = repo.CompleteGeneratedWork(t.Context(), op, []media.ArtifactContent{{SizeBytes: output.ByteSize, MIMEType: output.MIMEType, SHA256: output.SHA256}}); e != nil {
		t.Fatal(e)
	}
	// The controlled TLS fixture uses the same validated environment projection.
	if _, e = routes.ApplyEnvironment(t.Context(), storageEnvironmentFixture(t, owner, "controlled-tool-"+uuid.NewString(), "cos-frozen")); e != nil {
		t.Fatal(e)
	}
	timeline := exportTimeline(t)
	assetID := uuid.MustParse(output.MediaAssetID)
	timeline.Clips[0].AssetID = &assetID
	freeze := &fixedTimeline{timeline: timeline}
	makeStore := func(worker bool) *pgtool.Store {
		return pgtool.NewStore(runtime, func(*gorm.DB) tool.TimelineReader { return freeze }, func(tx *gorm.DB) tool.DerivedMedia {
			if worker {
				return mediawire.LegacyDerivedMedia(media.NewDerivedService(mediaWorkerStore(tx)))
			}
			return mediawire.LegacyDerivedMedia(media.NewDerivedService(mediaTestStore(tx)))
		}).WithStorageAdmission(func(tx *gorm.DB) tool.ToolStorageLedger { return pgmedia.NewStorageRoutes(tx) })
	}
	store := makeStore(false)
	workerStore := makeStore(true)
	job, e := store.Create(t.Context(), actor, project, uuid.New(), tool.CreateInput{CanvasID: uuid.New(), NodeID: uuid.New(), Revision: 1, OutputKind: tooldomain.OutputFCPXML})
	if e != nil {
		t.Fatal("admit", e)
	}
	renderer := editproject.NewRenderer(nil)
	worker := tool.NewRoutedWorker(workerStore, toolflow.NewRoutedObjects(registry, rr), renderer, flow.FFProber{}, flow.FFUploadRenderer{})
	work := tool.WorkID{JobID: job.ID, Attempt: 1, ExecutionID: uuid.New()}
	result, e := worker.Execute(t.Context(), work)
	if e != nil {
		t.Fatal("render/publish", e)
	}
	if result.Status != tooldomain.ReviewRequired || result.ArtifactID == nil || result.AssetID != nil || *writes != 4 {
		t.Fatalf("wrong produced metadata %+v writes %d", result, *writes)
	}
	if _, e = worker.Execute(t.Context(), work); e != nil || *writes != 4 {
		t.Fatal("replay created another object", e, *writes)
	}
	reader := objects.NewRoutedReadObjects(registry)
	query := tool.NewRoutedExportQuery(store, reader, reader, 5*time.Minute)
	preview, e := query.Preview(t.Context(), actor, project, job.ID)
	if e != nil || preview.Artifact == nil || !strings.Contains(preview.URL, "controlled-fixture-1250000000") {
		t.Fatal("preview exact location", e)
	}
	_, artifact, e := store.PreviewArtifact(t.Context(), actor, project, job.ID)
	if e != nil || artifact.ObjectLocation == nil || artifact.ObjectLocation.State != "accepted" || artifact.ObjectLocation.Ref.ProfileID != "cos-frozen" {
		t.Fatalf("artifact physical binding %+v %v", artifact, e)
	}
	var accepted int64
	if e = owner.Raw(`SELECT count(*) FROM media.object_location WHERE id=? AND state='accepted'`, artifact.ObjectLocation.ID).Scan(&accepted).Error; e != nil || accepted != 1 {
		t.Fatal("artifact location not durably accepted", e)
	}
	if _, _, e = query.Download(t.Context(), actor, project, job.ID); e == nil {
		t.Fatal("unreviewed output downloaded")
	}
	reviewed, e := store.Review(t.Context(), actor, job.ID, uuid.New(), tool.ReviewInput{ProjectID: project, Revision: result.Revision, SHA256: *result.SHA256, LocalReviewConfirmed: true})
	if e != nil || reviewed.Status != tooldomain.Succeeded {
		t.Fatal("review", e)
	}
	body, size, e := query.Download(t.Context(), actor, project, job.ID)
	if e != nil {
		t.Fatal("download", e)
	}
	b, e := io.ReadAll(body)
	closeErr := body.Close()
	if e != nil || closeErr != nil || int64(len(b)) != size || !strings.HasPrefix(string(b), "PK") {
		t.Fatal("download bytes", e, closeErr)
	}
}
