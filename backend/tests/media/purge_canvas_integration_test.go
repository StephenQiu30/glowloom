package media_test

import (
	"context"
	"io"
	"net"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/trace/noop"
	"google.golang.org/grpc"
	"gorm.io/gorm"

	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/media/contract"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type loseCanvasPrepareReply struct{ mediaapp.PurgeCanvasBoundary }

func (c loseCanvasPrepareReply) PrepareAssetPurge(ctx context.Context, purge canvas.AssetPurge) (canvas.AssetPurgeState, error) {
	_, err := c.PurgeCanvasBoundary.PrepareAssetPurge(ctx, purge)
	if err != nil {
		return "", err
	}
	return "", io.ErrUnexpectedEOF
}

func TestMediaPurgeIndependentCanvasFenceRetainsUnknownAndReleasesOnlyAfterCancel(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_CANVAS_SERVICE_DB_DSN")
	if dsn == "" {
		t.Skip("set an isolated Canvas service database")
	}
	conn, err := platformdb.Open(t.Context(), dsn, noop.NewTracerProvider())
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close() })
	var name, role string
	require.NoError(t, conn.DB.Raw(`SELECT current_database(),current_user`).Row().Scan(&name, &role))
	require.Equal(t, "canvas_service_test", name)
	require.Equal(t, "glowloom_canvas", role)
	lis, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	server := grpc.NewServer()
	token := uuid.NewString()
	pb.RegisterCanvasLifecycleServer(server, canvaswire.NewLifecycleServer(pgcanvas.NewServiceLifecycle(conn.DB), token))
	go func() { _ = server.Serve(lis) }()
	t.Cleanup(server.Stop)
	client, err := canvaswire.NewLifecycleClient("grpc://"+lis.Addr().String(), token)
	require.NoError(t, err)
	t.Cleanup(func() { _ = client.Close() })
	checkFence := func(asset uuid.UUID) error {
		return conn.DB.WithContext(t.Context()).Transaction(func(tx *gorm.DB) error {
			return pgcanvas.FenceAssetReferences(tx, []uuid.UUID{asset})
		})
	}
	for _, failure := range []string{"prepare_reply", "object_reply"} {
		t.Run(failure, func(t *testing.T) {
			db := libraryRuntimeDB(t)
			actor, _, in, keys, objects := purgeBinaryFixture(t, db)
			repo := mediaPurgeStore(db, libraryTestAccess, transferTestGuards, purgeTestReferenceFactory, time.Now)
			repo.PurgeStore.WithCanvasFence()
			repo.Worker.WithCanvasFence()
			created, err := repo.CreatePurge(t.Context(), mediaActor(actor), in)
			require.NoError(t, err)
			var asset uuid.UUID
			require.NoError(t, db.Raw(`SELECT asset_id FROM media.purge_item WHERE job_id=? AND item_index=0`, created.ID).Row().Scan(&asset))
			work := mediaapp.PurgeWorkID{JobID: created.ID, Attempt: 1, ExecutionID: uuid.NewString()}
			var boundary mediaapp.PurgeCanvasBoundary = client
			var remover mediaapp.PurgeObjects = objects
			unknown := &purgeUnknownRemove{purgeFixtureObjects: objects, once: true}
			if failure == "prepare_reply" {
				boundary = loseCanvasPrepareReply{client}
			} else {
				remover = unknown
			}
			current, err := mediaapp.NewPurgeWorker(repo.Worker, remover).WithCanvasFence(repo.Worker, boundary).Execute(t.Context(), work)
			require.NoError(t, err)
			require.EqualValues(t, "needs_reconciliation", current.Status)
			require.ErrorIs(t, checkFence(asset), canvas.ErrAssetFenced)
			cancelled, err := repo.ControlPurge(t.Context(), mediaActor(actor), created.ID, uuid.New(), current.Revision, "cancel")
			require.NoError(t, err)
			require.EqualValues(t, "cancel_requested", cancelled.Status)
			require.ErrorIs(t, checkFence(asset), canvas.ErrAssetFenced)
			work.ExecutionID = uuid.NewString()
			closed, err := mediaapp.NewPurgeWorker(repo.Worker, remover).WithCanvasFence(repo.Worker, client).Execute(t.Context(), work)
			require.NoError(t, err)
			if failure == "prepare_reply" {
				require.EqualValues(t, "cancelled", closed.Status)
				require.NoError(t, checkFence(asset))
			} else {
				require.EqualValues(t, "succeeded", closed.Status)
				require.Equal(t, len(keys), unknown.removeCount)
				require.ErrorIs(t, checkFence(asset), canvas.ErrAssetFenced)
			}
			for _, key := range keys {
				exists, err := glbTestObjects(t).Exists(t.Context(), key)
				require.NoError(t, err)
				require.Equal(t, failure == "prepare_reply", exists)
			}
		})
	}
}
