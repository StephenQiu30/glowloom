package media_test

import (
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
	tool "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
	tooldomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/domain"
)

func TestStorageDepthRemovalUsesCurrentAttemptAndRetiredEvidence(t *testing.T) {
	owner, _ := routedGeneratedDatabase(t)
	tx := owner.Begin()
	require.NoError(t, tx.Error)
	t.Cleanup(func() { require.NoError(t, tx.Rollback().Error) })
	actor, project := mediaStoreProject(t, tx)
	profile := media.StorageProfile{ID: "depth-cleanup-fence", Provider: "cos", Endpoint: "https://fixture-depth-cleanup-1250000000.cos.ap-beijing.myqcloud.com", Region: "ap-beijing", Bucket: "fixture-depth-cleanup-1250000000"}
	profile.SigningEndpoint = profile.Endpoint
	require.NoError(t, pgmedia.NewStorageRoutes(tx).RegisterProfiles(t.Context(), []media.StorageProfile{profile}))
	rollback := errors.New("rollback depth cleanup fixture")
	for _, tc := range []struct {
		name         string
		attempt      int
		kind         media.StorageWorkKind
		status       tooldomain.DepthStatus
		process      tooldomain.DepthProcessState
		cancelled    bool
		uncertain    bool
		retired      bool
		withoutOwner bool
		wrongProject bool
		wrongWork    bool
		allow        bool
	}{
		{name: "stopped cancelled attempt", attempt: 1, kind: media.StorageWorkKindDepth, status: tooldomain.DepthFailed, process: tooldomain.DepthProcessEnded, cancelled: true, allow: true},
		{name: "cancelled before process start", attempt: 1, kind: media.StorageWorkKindDepth, status: tooldomain.DepthFailed, process: tooldomain.DepthProcessNone, cancelled: true, allow: true},
		{name: "current attempt differs", attempt: 2, kind: media.StorageWorkKindDepth, status: tooldomain.DepthFailed, process: tooldomain.DepthProcessEnded, cancelled: true},
		{name: "storage work belongs to another attempt", attempt: 1, kind: media.StorageWorkKindDepth, status: tooldomain.DepthFailed, process: tooldomain.DepthProcessEnded, cancelled: true, wrongWork: true},
		{name: "storage work belongs to another project", attempt: 1, kind: media.StorageWorkKindDepth, status: tooldomain.DepthFailed, process: tooldomain.DepthProcessEnded, cancelled: true, wrongProject: true},
		{name: "no cancellation", attempt: 1, kind: media.StorageWorkKindDepth, status: tooldomain.DepthFailed, process: tooldomain.DepthProcessEnded},
		{name: "uncertain process", attempt: 1, kind: media.StorageWorkKindDepth, status: tooldomain.DepthFailed, process: tooldomain.DepthProcessEnded, cancelled: true, uncertain: true},
		{name: "process still running", attempt: 1, kind: media.StorageWorkKindDepth, status: tooldomain.DepthFailed, process: tooldomain.DepthProcessStarted, cancelled: true},
		{name: "reviewable output", attempt: 1, kind: media.StorageWorkKindDepth, status: tooldomain.DepthReviewRequired, process: tooldomain.DepthProcessEnded, cancelled: true},
		{name: "foreign active reference", attempt: 1, kind: media.StorageWorkKindOperation, status: tooldomain.DepthFailed, process: tooldomain.DepthProcessEnded, cancelled: true},
		{name: "foreign retired reference", attempt: 1, kind: media.StorageWorkKindOperation, status: tooldomain.DepthFailed, process: tooldomain.DepthProcessEnded, cancelled: true, retired: true, allow: true},
		{name: "owner policy absent", attempt: 1, kind: media.StorageWorkKindDepth, status: tooldomain.DepthFailed, process: tooldomain.DepthProcessEnded, cancelled: true, withoutOwner: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := tx.Transaction(func(inner *gorm.DB) error {
				job, intent, locationID := uuid.New(), uuid.New(), uuid.New()
				key := "fixture/depth/" + job.String()
				var activeWorker *uuid.UUID
				if tc.uncertain {
					worker := uuid.New()
					activeWorker = &worker
				}
				require.NoError(t, inner.Exec(`INSERT INTO mediatool.depth_job(
					id,project_id,org_id,actor_id,canvas_id,node_id,source_revision,source_asset_id,source_asset_revision,source_sha256,
					profile_id,frozen,frozen_sha256,status,stage,attempt,revision,process_state,cancellation_requested,execution_unconfirmed,
					needs_reconciliation,active_worker,created_at,updated_at)
					VALUES(?,?,?,?,?,?,1,?,1,repeat('a',64),?,'{}'::jsonb,repeat('b',64),?,'cleanup',?,1,?,?,?,?,?,now(),now())`,
					job, project, actor.OrgID, actor.ID, uuid.New(), uuid.New(), uuid.New(), tooldomain.DepthProfileID, tc.status, tc.attempt,
					tc.process, tc.cancelled, tc.uncertain, tc.uncertain, activeWorker).Error)
				require.NoError(t, inner.Exec(`INSERT INTO mediatool.depth_result_intent(job_id,attempt,asset_id,output_sha256,artifact_sha256,artifact,created_at)
					VALUES(?,1,?,repeat('c',64),repeat('d',64),'{}'::jsonb,now())`, job, uuid.New()).Error)
				work := tool.StorageOwner(tc.kind, project, job, 1)
				if tc.wrongProject {
					work.OwnerID = uuid.New()
				}
				if tc.wrongWork {
					work = tool.StorageOwner(tc.kind, project, job, 2)
				}
				require.NoError(t, inner.Exec(`INSERT INTO media.storage_work_intent(id,kind,owner_id,work_id,profile_id,bucket,config_revision,state,closed_at)
					VALUES(?,?,?,?,?,?,'fixture','cancelled',now())`, intent, work.Kind, work.OwnerID, work.WorkID, profile.ID, profile.Bucket).Error)
				require.NoError(t, inner.Exec(`INSERT INTO media.object_location(id,profile_id,bucket,object_key,owner_intent_id,state)
					VALUES(?,?,?,?,?,'reserved')`, locationID, profile.ID, profile.Bucket, key, intent).Error)
				status := tool.DepthObjectStatusPending
				if tc.retired {
					status = tool.DepthObjectStatusRemoved
				}
				require.NoError(t, inner.Exec(`INSERT INTO mediatool.depth_object(job_id,attempt,kind,object_key,sha256,byte_size,mime_type,status,updated_at,object_location_id)
					VALUES(?,1,'original',?,repeat('c',64),12,'video/mp4',?,now(),?)`, job, key, status, locationID).Error)
				require.NoError(t, inner.Exec(`SET LOCAL ROLE glowloom_app`).Error)
				routes := mediawire.NewStorageCleanupRoutes(inner)
				if tc.withoutOwner {
					routes = pgmedia.NewStorageRoutes(inner)
				}
				location, err := routes.ReadLocation(t.Context(), locationID)
				require.NoError(t, err)
				allowed, err := routes.BeginWorkRemoval(t.Context(), intent, location)
				require.NoError(t, err)
				require.Equal(t, tc.allow, allowed)
				persisted, err := routes.ReadLocation(t.Context(), locationID)
				require.NoError(t, err)
				expected := mediadomain.ObjectLocationReserved
				if tc.allow {
					expected = mediadomain.ObjectLocationDeletePending
				}
				require.Equal(t, expected, persisted.State)
				return rollback
			})
			require.ErrorIs(t, err, rollback)
		})
	}
}
