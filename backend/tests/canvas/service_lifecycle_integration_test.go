package canvas_test

import (
	"context"
	"errors"
	"net"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"

	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	workspacewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/workspace"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	canvascontract "github.com/StephenQiu30/glowloom-server/backend/internal/media/contract"
)

func independentCanvasLifecycle(t *testing.T) (*gorm.DB, *canvaswire.LifecycleClient) {
	t.Helper()
	db := independentCanvasDatabase(t)
	origin, token := startCanvasLifecycle(t, db)
	client, err := canvaswire.NewLifecycleClient(origin, token)
	require.NoError(t, err)
	t.Cleanup(func() { _ = client.Close() })
	untrusted, err := canvaswire.NewLifecycleClient(origin, uuid.NewString())
	require.NoError(t, err)
	defer func() { assert.NoError(t, untrusted.Close()) }()
	_, err = untrusted.Client.RegisterProject(t.Context(), registration())
	require.Equal(t, codes.Unauthenticated, status.Code(err))
	return db, client
}

func independentCanvasDatabase(t *testing.T) *gorm.DB {
	t.Helper()
	const dsn = "GLOWLOOM_TEST_CANVAS_SERVICE_DB_DSN"
	if os.Getenv(dsn) == "" {
		t.Skip("set GLOWLOOM_TEST_CANVAS_SERVICE_DB_DSN to a restricted isolated Canvas database")
	}
	db := canvasDB(t, dsn)
	var role, name string
	var backendSchemas int
	require.NoError(t, db.Raw(`SELECT current_user,current_database(),(SELECT count(*) FROM pg_namespace WHERE nspname IN ('identity','workspace','media','agent_business'))`).
		Row().Scan(&role, &name, &backendSchemas))
	require.Equal(t, "glowloom_canvas", role)
	require.Equal(t, "canvas_service_test", name)
	require.Zero(t, backendSchemas)
	return db
}

func startCanvasLifecycle(t *testing.T, db *gorm.DB) (string, string) {
	t.Helper()
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	grpcServer := grpc.NewServer()
	token := uuid.NewString()
	pb.RegisterCanvasLifecycleServer(grpcServer, canvaswire.NewLifecycleServer(pgcanvas.NewServiceLifecycle(db), token).WithMutations(db, nil))
	go func() { _ = grpcServer.Serve(listener) }()
	t.Cleanup(grpcServer.Stop)
	return "grpc://" + listener.Addr().String(), token
}

func registration() *pb.ProjectRegistrationRequest {
	return &pb.ProjectRegistrationRequest{
		OperationId: uuid.NewString(), ProjectId: uuid.NewString(), CanvasId: uuid.NewString(),
		OrgId: uuid.NewString(), ScopeId: uuid.NewString(), Name: "待发布项目画布",
	}
}

func TestIndependentCanvasProjectRegistrationCompensatesLostReplyAndLateCreate(t *testing.T) {
	db, c := independentCanvasLifecycle(t)
	ctx := t.Context()
	req := registration()
	created, err := c.Client.RegisterProject(ctx, req)
	require.NoError(t, err)
	require.Equal(t, pb.ProjectRegistrationStatus_PROJECT_REGISTRATION_STATUS_CREATED, created.Status)
	replayed, err := c.Client.RegisterProject(ctx, req)
	require.NoError(t, err)
	require.Equal(t, created.GetOperationId(), replayed.GetOperationId())
	require.Equal(t, created.GetCanvasId(), replayed.GetCanvasId())
	_, err = c.Client.RegisterProject(ctx, &pb.ProjectRegistrationRequest{
		OperationId: uuid.NewString(), ProjectId: req.ProjectId, CanvasId: req.CanvasId,
		OrgId: req.OrgId, ScopeId: req.ScopeId, Name: req.Name,
	})
	require.Equal(t, codes.FailedPrecondition, status.Code(err))
	for range 2 {
		aborted, err := c.Client.AbortProject(ctx, req)
		require.NoError(t, err)
		require.Equal(t, pb.ProjectRegistrationStatus_PROJECT_REGISTRATION_STATUS_ABORTED, aborted.Status)
	}
	late, err := c.Client.RegisterProject(ctx, req)
	require.NoError(t, err)
	require.Equal(t, pb.ProjectRegistrationStatus_PROJECT_REGISTRATION_STATUS_ABORTED, late.Status)
	var visible int
	require.NoError(t, db.Raw(`SELECT count(*) FROM canvas.document WHERE id=? AND NOT is_delete`, req.CanvasId).Scan(&visible).Error)
	require.Zero(t, visible)

	req = registration()
	_, err = c.Client.AbortProject(ctx, req)
	require.NoError(t, err)
	late, err = c.Client.RegisterProject(ctx, req)
	require.NoError(t, err)
	require.Equal(t, pb.ProjectRegistrationStatus_PROJECT_REGISTRATION_STATUS_ABORTED, late.Status)
	require.NoError(t, db.Raw(`SELECT count(*) FROM canvas.document WHERE id=?`, req.CanvasId).Scan(&visible).Error)
	require.Zero(t, visible)
}

type lostProjectRegistrationReply struct {
	workspaceapp.ProjectCanvasProvisioner
}

func (c lostProjectRegistrationReply) RegisterProject(ctx context.Context, input canvasapp.ProjectRegistration) (canvasapp.ProjectRegistrationState, error) {
	_, err := c.ProjectCanvasProvisioner.RegisterProject(ctx, input)
	if err != nil {
		return "", err
	}
	return "", errors.New("Canvas committed before the reply was lost")
}

func TestIndependentCanvasProjectWorkerCompensatesWhenOwnerLosesAuthority(t *testing.T) {
	if os.Getenv("GLOWLOOM_TEST_CANVAS_AUTHORITY_DB_DSN") == "" || os.Getenv("GLOWLOOM_TEST_CANVAS_REDIS_URL") == "" {
		t.Skip("set isolated Canvas authority and Redis fixtures")
	}
	canvasDBConn, lifecycle := independentCanvasLifecycle(t)
	backendDB := canvasDB(t, "GLOWLOOM_TEST_CANVAS_AUTHORITY_DB_DSN")
	_, login, actor := canvasAccessFixture(t, backendDB, liveOrigin)
	ctx := t.Context()
	projects := workspacewire.ProvideWorkspaceLifecycleStore(backendDB)
	creator := workspaceapp.NewCreateProjectCommand(projects, time.Now)
	key := uuid.New()
	input := workspacesource.CreateProjectInput{Name: "补偿测试项目", AspectRatio: "16:9", StyleType: "realistic", RequestID: uuid.NewString()}
	reserved, err := creator.ExecuteIdempotent(ctx, actor, key, input)
	require.NoError(t, err)
	replay, err := creator.ExecuteIdempotent(ctx, actor, key, input)
	require.NoError(t, err)
	require.Equal(t, reserved.ID, replay.ID)
	require.Equal(t, reserved.CanvasID, replay.CanvasID)
	var operation uuid.UUID
	require.NoError(t, backendDB.Raw(`SELECT canvas_operation_id FROM workspace.project_creation_receipt WHERE project_id=?`, reserved.ID).Row().Scan(&operation))
	err = workspaceapp.NewProjectProvisioningWorker(projects, lostProjectRegistrationReply{lifecycle}).Execute(ctx, operation)
	require.ErrorContains(t, err, "reply was lost")
	var graphCount int
	require.NoError(t, canvasDBConn.Raw(`SELECT count(*) FROM canvas.document WHERE id=? AND NOT is_delete`, reserved.CanvasID).Scan(&graphCount).Error)
	require.Equal(t, 1, graphCount)
	pending, err := workspaceapp.NewProjectCreationRecoveryQuery(projects).Resolve(ctx, actor, key)
	require.NoError(t, err)
	require.Equal(t, "pending", pending.State)
	require.Nil(t, pending.ProjectID)
	require.NoError(t, backendDB.Exec(`UPDATE identity.user_session SET revoked_at=now() WHERE id=?`, login.Session.ID).Error)
	worker := workspaceapp.NewProjectProvisioningWorker(projects, lifecycle)
	require.NoError(t, worker.Execute(ctx, operation))
	require.NoError(t, worker.Execute(ctx, operation))
	failed, err := projects.ReadProjectProvisioning(ctx, operation)
	require.NoError(t, err)
	require.Equal(t, "failed", failed.State)
	require.NoError(t, canvasDBConn.Raw(`SELECT count(*) FROM canvas.document WHERE id=? AND NOT is_delete`, reserved.CanvasID).Scan(&graphCount).Error)
	require.Zero(t, graphCount)
	require.NoError(t, backendDB.Raw(`SELECT count(*) FROM billing.budget WHERE project_id=?`, reserved.ID).Scan(&graphCount).Error)
	require.Zero(t, graphCount)
}

func TestIndependentCanvasWatermarkSerializesWithCommitAndRejectsStaleProof(t *testing.T) {
	db, c := independentCanvasLifecycle(t)
	ctx := t.Context()
	account, project := uuid.New(), uuid.New()
	snapshot := []canvasapp.AuthorityVersion{
		{Kind: "project", Subject: project, Revision: 3},
		{Kind: "account", Subject: account, Revision: 1},
	}
	event := &pb.AuthorityInvalidationRequest{EventId: uuid.NewString(), Versions: []*pb.AuthorityVersion{
		{Kind: "account", SubjectId: account.String(), Revision: 2}, {Kind: "project", SubjectId: project.String(), Revision: 4},
	}}
	tx := db.Begin()
	require.NoError(t, tx.Error)
	defer tx.Rollback()
	require.NoError(t, pgcanvas.FenceAuthority(tx, time.Now().Add(time.Minute), snapshot))
	result := make(chan error, 1)
	go func() {
		receipt, err := c.Client.InvalidateAuthority(ctx, event)
		if err == nil && receipt.GetEventId() != event.GetEventId() {
			err = canvasapp.ErrServiceConflict
		}
		result <- err
	}()
	select {
	case err := <-result:
		t.Fatalf("invalidation acknowledged before the document lock was released: %v", err)
	case <-time.After(60 * time.Millisecond):
	}
	require.NoError(t, tx.Commit().Error)
	require.NoError(t, <-result)

	event.Versions[0], event.Versions[1] = event.Versions[1], event.Versions[0]
	_, err := c.Client.InvalidateAuthority(ctx, event)
	require.NoError(t, err)
	event.Versions[0].Revision = 3
	_, err = c.Client.InvalidateAuthority(ctx, event)
	require.Equal(t, codes.FailedPrecondition, status.Code(err))
	event.EventId = uuid.NewString()
	_, err = c.Client.InvalidateAuthority(ctx, event)
	require.NoError(t, err)
	err = db.Transaction(func(tx *gorm.DB) error { return pgcanvas.FenceAuthority(tx, time.Now().Add(time.Minute), snapshot) })
	require.ErrorIs(t, err, identity.ErrForbidden)
	// A fresh project does not compensate for an outdated account, even
	// when the IDs are supplied in reverse lock order.
	snapshot[0].Revision = 4
	err = db.Transaction(func(tx *gorm.DB) error { return pgcanvas.FenceAuthority(tx, time.Now().Add(time.Minute), snapshot) })
	require.ErrorIs(t, err, identity.ErrForbidden)
	snapshot[0].Revision, snapshot[1].Revision = 4, 2
	require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
		return pgcanvas.FenceAuthority(tx, time.Now().Add(time.Minute), snapshot)
	}))
	err = db.Transaction(func(tx *gorm.DB) error { return pgcanvas.FenceAuthority(tx, time.Now().Add(-time.Minute), snapshot) })
	require.ErrorIs(t, err, identity.ErrForbidden)
}

func TestIndependentCanvasPurgePreservesRetainedReferencesAndFencesLateWriters(t *testing.T) {
	db, c := independentCanvasLifecycle(t)
	ctx := t.Context()
	project := registration()
	_, err := c.Client.RegisterProject(ctx, project)
	require.NoError(t, err)
	asset := uuid.New()
	err = db.Transaction(func(tx *gorm.DB) error {
		if err := pgcanvas.FenceAssetReferences(tx, []uuid.UUID{asset}); err != nil {
			return err
		}
		return tx.Exec(`INSERT INTO canvas.node(id,document_id,title,node_type,ref_type,ref_id,x,y,is_delete)
VALUES(?,?,'已移除素材','image','media_asset',?,0,0,true)`, uuid.New(), project.CanvasId, asset).Error
	})
	require.NoError(t, err)
	inUse, err := c.Client.PrepareAssetPurge(ctx, &pb.AssetPurgeRequest{AssetId: asset.String(), PurgeId: uuid.NewString(), AssetRevision: 7})
	require.NoError(t, err)
	require.Equal(t, pb.AssetPurgeStatus_ASSET_PURGE_STATUS_IN_USE, inUse.Status)

	unreferenced := uuid.New()
	toPurge := &pb.AssetPurgeRequest{AssetId: unreferenced.String(), PurgeId: uuid.NewString(), AssetRevision: 8}
	for range 2 {
		ready, err := c.Client.PrepareAssetPurge(ctx, toPurge)
		require.NoError(t, err)
		require.Equal(t, pb.AssetPurgeStatus_ASSET_PURGE_STATUS_PREPARED, ready.Status)
	}
	check := func(tx *gorm.DB) error { return pgcanvas.FenceAssetReferences(tx, []uuid.UUID{unreferenced}) }
	require.ErrorIs(t, db.Transaction(check), canvascontract.ErrAssetFenced)
	_, err = c.Client.CancelAssetPurge(ctx, toPurge)
	require.NoError(t, err)
	late, err := c.Client.PrepareAssetPurge(ctx, toPurge)
	require.NoError(t, err)
	require.Equal(t, pb.AssetPurgeStatus_ASSET_PURGE_STATUS_CANCELLED, late.Status)
	require.NoError(t, db.Transaction(check))
	toPurge.PurgeId = uuid.NewString()
	_, err = c.Client.PrepareAssetPurge(ctx, toPurge)
	require.NoError(t, err)
	for range 2 {
		final, err := c.Client.CompleteAssetPurge(ctx, toPurge)
		require.NoError(t, err)
		require.Equal(t, pb.AssetPurgeStatus_ASSET_PURGE_STATUS_PURGED, final.Status)
	}
	_, err = c.Client.CancelAssetPurge(ctx, toPurge)
	require.Equal(t, codes.FailedPrecondition, status.Code(err))
	require.ErrorIs(t, db.Transaction(check), canvascontract.ErrAssetFenced)
}
