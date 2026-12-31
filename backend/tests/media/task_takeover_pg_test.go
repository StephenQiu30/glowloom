package media_test

import (
	"context"
	"errors"
	"io"
	"strconv"
	"testing"
	"time"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"

	"github.com/google/uuid"
	"gorm.io/gorm"

	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
	toolff "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/ffmpeg"
	toolpg "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/postgres"
	tooltask "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/task"
	toolapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
	tooldomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/taskfixture"
)

var errTakeoverStorage = errors.New("isolated storage outage after recovered claim")

type unavailableTaskObjects struct{}

func (unavailableTaskObjects) Get(context.Context, string) (io.ReadCloser, error) {
	return nil, errTakeoverStorage
}
func (unavailableTaskObjects) Stat(context.Context, string) (mediaapp.ObjectInfo, error) {
	return mediaapp.ObjectInfo{}, errTakeoverStorage
}
func (unavailableTaskObjects) PutIfAbsent(context.Context, string, io.Reader, int64, string, string) error {
	return errTakeoverStorage
}

// A process may disappear after the domain claim commits. The next SQL epoch
// must recover that same attempt; a dead active_worker cannot block it forever.
func TestExportTaskRecoversAbandonedDomainOwner(t *testing.T) {
	t.Run("immediate", func(t *testing.T) { checkExportTakeover(t, 0, false) })
	t.Run("interrupted_reclaims", func(t *testing.T) { checkExportTakeover(t, 3, false) })
	t.Run("unrelated_owner", func(t *testing.T) { checkExportTakeover(t, 3, true) })
}

func checkExportTakeover(t *testing.T, missed int, foreign bool) {
	t.Helper()
	db := mediaStoreDB(t)
	actor, project := mediaStoreProject(t, db)
	timeline := exportTimeline(t)
	timeline.Tracks[0].Kind = "subtitle"
	timeline.Clips[0].Kind = "subtitle"
	timeline.Clips[0].AssetID = nil
	timeline.Clips[0].Text = "recovery"
	create := toolpg.NewStore(db, func(*gorm.DB) toolapp.TimelineReader { return &fixedTimeline{timeline: timeline} }, func(tx *gorm.DB) toolapp.DerivedMedia {
		return mediawire.LegacyDerivedMedia(mediaapp.NewDerivedService(mediaTestStore(tx)))
	})
	store := toolpg.NewStore(db, func(*gorm.DB) toolapp.TimelineReader { return &fixedTimeline{timeline: timeline} }, func(tx *gorm.DB) toolapp.DerivedMedia {
		return mediawire.LegacyDerivedMedia(mediaapp.NewDerivedService(mediaWorkerStore(tx)))
	})
	job, err := create.Create(t.Context(), actor, project, uuid.New(), toolapp.CreateInput{CanvasID: uuid.New(), NodeID: uuid.New(), Revision: 1})
	if err != nil {
		t.Fatal(err)
	}
	var businessID string
	if err := db.Raw("SELECT business_id FROM infra.task_work WHERE kind=? AND reference @> ?::jsonb", tooltask.Export, `{"job_id":"`+job.ID.String()+`"}`).Scan(&businessID).Error; err != nil || businessID == "" {
		t.Fatal(businessID, err)
	}
	jobs := taskruntime.NewStore(db).ForBusiness(businessID)
	lease, err := jobs.Claim(t.Context(), []string{tooltask.Export}, "lost-process", time.Minute)
	if err != nil || lease == nil {
		t.Fatal(lease, err)
	}
	owner := lease.BusinessID
	if foreign {
		owner = uuid.NewString()
	}
	oldID := uuid.NewSHA1(uuid.NameSpaceOID, []byte(lease.Kind+"/"+owner+"/"+strconv.FormatInt(lease.Epoch, 10)))
	if _, err := store.Claim(t.Context(), toolapp.WorkID{JobID: job.ID, Attempt: 1, ExecutionID: oldID}); err != nil {
		t.Fatal(err)
	}
	// Simulate a replacement process losing its lease before it even
	// reaches the renderer. No intermediate claim touches the export.
	for i := 0; i <= missed; i++ {
		if err := db.Exec("UPDATE infra.task_work SET lease_until=clock_timestamp()-interval '1 second' WHERE kind=? AND business_id=?", tooltask.Export, businessID).Error; err != nil {
			t.Fatal(err)
		}
		if i < missed {
			next, err := jobs.Claim(t.Context(), []string{tooltask.Export}, "interrupted-takeover", time.Minute)
			if err != nil || next == nil || next.Epoch != lease.Epoch+int64(i)+1 {
				t.Fatalf("takeover %d: %v %v", i, next, err)
			}
		}
	}
	renderer, err := toolff.NewRenderer(mediaflow.FFProber{})
	if err != nil {
		t.Fatal(err)
	}
	worker := toolapp.NewWorker(store, unavailableTaskObjects{}, renderer, mediaflow.FFProber{}, mediaflow.FFUploadRenderer{})
	handle := tooltask.ExportHandler(worker, store)
	observed := make(chan error, 1)
	taskfixture.StartWork(t, db, tooltask.Export, map[string]any{"job_id": job.ID}, func(ctx context.Context, j taskruntime.Job) (time.Time, error) {
		next, err := handle(ctx, j)
		select {
		case observed <- err:
		default:
		}
		return next, err
	})
	select {
	case err := <-observed:
		if foreign {
			if !errors.Is(err, toolapp.ErrWorkerBusy) {
				t.Fatalf("unexpected takeover of unrelated execution: %v", err)
			}
			if _, err := store.Claim(t.Context(), toolapp.WorkID{JobID: job.ID, Attempt: 1, ExecutionID: uuid.New()}); !errors.Is(err, toolapp.ErrWorkerBusy) {
				t.Fatalf("unrelated execution was released: %v", err)
			}
			return
		}
		if !errors.Is(err, errTakeoverStorage) {
			t.Fatalf("recovered attempt did not reach its original storage phase: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("takeover failed to execute")
	}
}

func TestExportTaskRendersDecodableVideoThroughPostgresWorker(t *testing.T) {
	db := mediatoolFixtureDB(t)
	actor, project := mediaStoreProject(t, db)
	timeline := exportTimeline(t)
	timeline.Tracks[0].Kind = "subtitle"
	timeline.Clips[0].Kind = "subtitle"
	timeline.Clips[0].AssetID = nil
	timeline.Clips[0].Text = "Actual worker export"
	timeline.Clips[0].DurationMS = 800
	create := mediatoolExportStore(db, func(*gorm.DB) toolapp.TimelineReader { return &fixedTimeline{timeline: timeline} }, func(tx *gorm.DB) toolapp.DerivedMedia {
		return mediawire.LegacyDerivedMedia(mediaapp.NewDerivedService(mediaTestStore(tx)))
	})
	store := mediatoolExportStore(db, func(*gorm.DB) toolapp.TimelineReader { return &fixedTimeline{timeline: timeline} }, func(tx *gorm.DB) toolapp.DerivedMedia {
		return mediawire.LegacyDerivedMedia(mediaapp.NewDerivedService(mediaWorkerStore(tx)))
	})
	job, err := create.Create(t.Context(), actor, project, uuid.New(), toolapp.CreateInput{CanvasID: uuid.New(), NodeID: uuid.New(), Revision: 1})
	if err != nil {
		t.Fatal(err)
	}
	objects := mediatoolRoutedObjects(t, db)
	renderer, err := toolff.NewRenderer(mediaflow.FFProber{})
	if err != nil {
		t.Fatal(err)
	}
	worker := toolapp.NewRoutedWorker(store, objects, renderer, mediaflow.FFProber{}, mediaflow.FFUploadRenderer{})
	taskfixture.RunWork(t, db, tooltask.Export, map[string]any{"job_id": job.ID}, tooltask.ExportHandler(worker, store))
	final, err := create.Get(t.Context(), actor, project, job.ID)
	if err != nil || final.Status != tooldomain.ReviewRequired || final.AssetID == nil {
		t.Fatalf("actual render publication: %+v %v", final, err)
	}
	var key string
	if err := db.Raw("SELECT object_key FROM media.media_asset WHERE id=?", *final.AssetID).Scan(&key).Error; err != nil || key == "" {
		t.Fatal(key, err)
	}
	var saved struct{ ProfileID, Bucket string }
	if err := db.Raw(`SELECT l.profile_id,l.bucket FROM media.media_asset a JOIN media.object_location l ON l.id=a.object_location_id AND l.object_key=a.object_key WHERE a.id=?`, *final.AssetID).Scan(&saved).Error; err != nil {
		t.Fatal(err)
	}
	body, err := mediaFixtureReadObjects(t).Get(t.Context(), mediadomain.ObjectRef{ProfileID: saved.ProfileID, Bucket: saved.Bucket, Key: key})
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := body.Close(); err != nil {
			t.Error(err)
		}
	}()
	file, err := mediaapp.ReadUpload(t.Context(), body, "worker.mp4")
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := file.Close(); err != nil {
			t.Error(err)
		}
	}()
	probe, err := (mediaflow.FFProber{}).Probe(t.Context(), file)
	if err != nil || probe.Kind != mediadomain.KindVideo || probe.DurationMS == nil || *probe.DurationMS < 700 {
		t.Fatalf("real ffprobe output: %+v %v", probe, err)
	}
}
