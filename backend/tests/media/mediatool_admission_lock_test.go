package media_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	toolapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
	tooldomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/domain"
)

type toolAdmissionTrace struct {
	logger.Interface
	project     string
	locks       []string
	beforeQuota []string
	quotaChecks int
}

func (l *toolAdmissionTrace) Trace(_ context.Context, _ time.Time, query func() (string, int64), _ error) {
	sql, _ := query()
	statement := strings.ToLower(strings.Join(strings.Fields(strings.ReplaceAll(sql, `"`, "")), " "))
	if strings.HasPrefix(statement, "select ") && strings.Contains(statement, " from workspace.project ") && strings.Contains(statement, l.project) && strings.HasSuffix(statement, " for update") {
		l.locks = append(l.locks, statement)
	}
	if strings.HasPrefix(statement, "select count(") && strings.Contains(statement, l.project) && (strings.Contains(statement, " from mediatool.export_job ") || strings.Contains(statement, " from mediatool.depth_job ")) {
		l.quotaChecks++
		// Source validation can independently authorize access after the quota check.
		l.beforeQuota = append(l.beforeQuota[:0], l.locks...)
	}
}

func traceToolAdmission(db *gorm.DB, project uuid.UUID) (*gorm.DB, *toolAdmissionTrace) {
	trace := &toolAdmissionTrace{Interface: logger.Default.LogMode(logger.Silent), project: project.String()}
	return db.Session(&gorm.Session{Logger: trace}), trace
}

func (l *toolAdmissionTrace) assertAuthorizedLock(t *testing.T, action string) {
	t.Helper()
	if l.quotaChecks != 1 || len(l.beforeQuota) != 1 || !strings.Contains(l.beforeQuota[0], "owner_scope_id") {
		t.Errorf("%s should check quota once under the project write lock from Workspace authorization: quota checks=%d, project locks=%v", action, l.quotaChecks, l.beforeQuota)
	}
	l.locks, l.beforeQuota, l.quotaChecks = nil, nil, 0
}

func TestMediaToolAdmissionUsesProjectAuthorizationLock(t *testing.T) {
	t.Run("export", func(t *testing.T) {
		db := mediatoolFixtureDB(t)
		actor, project := mediaStoreProject(t, db)
		timeline := exportTimeline(t)
		timeline.Tracks[0].Kind = "subtitle"
		timeline.Clips[0].Kind = "subtitle"
		timeline.Clips[0].AssetID = nil
		timeline.Clips[0].Text = "synthetic caption"
		reader := func(*gorm.DB) toolapp.TimelineReader { return &fixedTimeline{timeline: timeline} }
		traced, trace := traceToolAdmission(db, project)
		requestMedia := func(tx *gorm.DB) toolapp.DerivedMedia {
			return mediawire.LegacyDerivedMedia(mediaapp.NewDerivedService(mediaTestStore(tx)))
		}
		store := mediatoolExportStore(traced, reader, requestMedia)
		worker := mediatoolExportStore(db, reader, func(tx *gorm.DB) toolapp.DerivedMedia {
			return mediawire.LegacyDerivedMedia(mediaapp.NewDerivedService(mediaWorkerStore(tx)))
		})
		input := toolapp.CreateInput{CanvasID: uuid.New(), NodeID: uuid.New(), Revision: 1}
		job, err := store.Create(t.Context(), actor, project, uuid.New(), input)
		if err != nil || job.Status != tooldomain.Queued {
			t.Fatalf("export admission: %+v, %v", job, err)
		}
		trace.assertAuthorizedLock(t, "export admission")
		plain := mediatoolExportStore(db, reader, requestMedia)
		if _, err := plain.Control(t.Context(), actor, project, job.ID, uuid.New(), job.Revision, "cancel"); err != nil {
			t.Fatal(err)
		}
		if _, err := worker.Claim(t.Context(), toolapp.WorkID{JobID: job.ID, Attempt: 1}); !errors.Is(err, toolapp.ErrCancelled) {
			t.Fatalf("queued export cancellation: %v", err)
		}
		job, err = plain.Get(t.Context(), actor, project, job.ID)
		if err != nil || job.Status != tooldomain.Cancelled {
			t.Fatalf("cancelled export: %+v, %v", job, err)
		}
		retried, err := store.Control(t.Context(), actor, project, job.ID, uuid.New(), job.Revision, "retry")
		if err != nil || retried.Status != tooldomain.Queued || retried.Attempt != 2 {
			t.Fatalf("export retry: %+v, %v", retried, err)
		}
		trace.assertAuthorizedLock(t, "export retry")
		if _, err := plain.Create(t.Context(), actor, project, uuid.New(), input); err != nil {
			t.Fatal(err)
		}
		if _, err := store.Create(t.Context(), actor, project, uuid.New(), input); !errors.Is(err, toolapp.ErrConflict) {
			t.Fatalf("export capacity returned %v", err)
		}
		trace.assertAuthorizedLock(t, "export at capacity")
	})

	t.Run("depth", func(t *testing.T) {
		f, job := depthLockFixture(t)
		traced, trace := traceToolAdmission(f.db, f.project)
		store := depthStore(traced, true)
		second, err := store.Create(t.Context(), f.actor, f.project, uuid.New(), f.input)
		if err != nil || second.Status != tooldomain.DepthQueued {
			t.Fatalf("depth admission: %+v, %v", second, err)
		}
		trace.assertAuthorizedLock(t, "depth admission")
		if _, err := store.Create(t.Context(), f.actor, f.project, uuid.New(), f.input); !errors.Is(err, toolapp.ErrConflict) {
			t.Fatalf("depth capacity returned %v", err)
		}
		trace.assertAuthorizedLock(t, "depth at capacity")
		work := toolapp.DepthWorkID{JobID: job.ID, Attempt: 1, ExecutionID: uuid.New()}
		if _, err := f.workerStore.Claim(t.Context(), work); err != nil {
			t.Fatal(err)
		}
		job, err = f.workerStore.Finish(t.Context(), work, true, false, "dependency_unavailable")
		if err != nil || !job.Retryable {
			t.Fatalf("retryable depth failure: %+v, %v", job, err)
		}
		retried, err := store.Control(t.Context(), f.actor, f.project, job.ID, uuid.New(), job.Revision, "retry")
		if err != nil || retried.Status != tooldomain.DepthQueued || retried.Attempt != 2 {
			t.Fatalf("depth retry: %+v, %v", retried, err)
		}
		trace.assertAuthorizedLock(t, "depth retry")
	})
}
