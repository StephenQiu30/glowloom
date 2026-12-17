package canvas

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	canvascontract "github.com/StephenQiu30/glowloom-server/backend/internal/media/contract"
)

const lifecycleAudience = "canvas-service"

// LifecycleStore persists project bindings, authority invalidations, and asset purge fences.
type LifecycleStore interface {
	generationInputStore
	app.AssetInventory
	RegisterProject(context.Context, app.ProjectRegistration) (app.ProjectRegistrationState, error)
	AbortProject(context.Context, app.ProjectRegistration) (app.ProjectRegistrationState, error)
	ReadDocumentBinding(context.Context, uuid.UUID) (app.DocumentBinding, error)
	InvalidateAuthority(context.Context, uuid.UUID, []app.AuthorityVersion) error
	PrepareAssetPurge(context.Context, canvascontract.AssetPurge) (canvascontract.AssetPurgeState, error)
	CancelAssetPurge(context.Context, canvascontract.AssetPurge) (canvascontract.AssetPurgeState, error)
	CompleteAssetPurge(context.Context, canvascontract.AssetPurge) (canvascontract.AssetPurgeState, error)
}

// LifecycleServer serves the authenticated Canvas lifecycle RPCs.
type LifecycleServer struct {
	mutations    *mutationService
	onInvalidate func()
	pb.UnimplementedCanvasLifecycleServer
	store LifecycleStore
	token string
}

// WithAuthorityInvalidationNotify wakes active live sockets immediately when
// Backend propagates an authority revocation watermark.
func (s *LifecycleServer) WithAuthorityInvalidationNotify(notify func()) *LifecycleServer {
	s.onInvalidate = notify
	return s
}

// NewLifecycleServer binds the lifecycle store and service credential to the gRPC adapter.
func NewLifecycleServer(store LifecycleStore, token string) *LifecycleServer {
	return &LifecycleServer{store: store, token: token}
}

// RegisterProject creates or replays the Canvas binding for a Backend project.
func (s *LifecycleServer) RegisterProject(ctx context.Context, req *pb.ProjectRegistrationRequest) (*pb.ProjectRegistrationReceipt, error) {
	return s.project(ctx, req, s.store.RegisterProject)
}

// AbortProject retires the registration associated with the original project creation.
func (s *LifecycleServer) AbortProject(ctx context.Context, req *pb.ProjectRegistrationRequest) (*pb.ProjectRegistrationReceipt, error) {
	return s.project(ctx, req, s.store.AbortProject)
}

// GetDocumentBinding returns the current document location and revision.
func (s *LifecycleServer) GetDocumentBinding(ctx context.Context, req *pb.DocumentBindingRequest) (*pb.DocumentBinding, error) {
	if err := authenticateInternalCanvas(ctx, s.token, lifecycleAudience); err != nil {
		return nil, err
	}
	id, err := uuid.Parse(req.GetCanvasId())
	if err != nil || id == uuid.Nil {
		return nil, status.Error(codes.InvalidArgument, "invalid Canvas document")
	}
	var binding app.DocumentBinding
	if req.IncludeDeleted && s.mutations != nil {
		binding, err = s.mutations.owner.ReadMutationBinding(ctx, id)
	} else {
		binding, err = s.store.ReadDocumentBinding(ctx, id)
	}
	if errors.Is(err, app.ErrNotFound) {
		return nil, status.Error(codes.NotFound, "Canvas document unavailable")
	}
	if err != nil {
		return nil, lifecycleError(err)
	}
	return &pb.DocumentBinding{
		CanvasId: binding.CanvasID.String(), ProjectId: binding.ProjectID.String(), ScopeId: binding.ScopeID.String(),
		Revision: binding.Revision, CreatedAtUnixMicros: binding.CreatedAt.UnixMicro(), UpdatedAtUnixMicros: binding.UpdatedAt.UnixMicro(),
	}, nil
}

func (s *LifecycleServer) project(ctx context.Context, req *pb.ProjectRegistrationRequest, action func(context.Context, app.ProjectRegistration) (app.ProjectRegistrationState, error)) (*pb.ProjectRegistrationReceipt, error) {
	if err := authenticateInternalCanvas(ctx, s.token, lifecycleAudience); err != nil {
		return nil, err
	}
	input := app.ProjectRegistration{Name: req.GetName()}
	if seed := req.GetAssetSeed(); seed != nil {
		input.Seed = &app.AssetSeed{Kind: seed.Kind, TemplateKey: seed.TemplateKey, RequestHash: seed.RequestHash}
		if !readUUIDs([]string{seed.ActorId, seed.Key}, []*uuid.UUID{&input.Seed.ActorID, &input.Seed.Key}) || len(seed.RequestHash) != 64 {
			return nil, status.Error(codes.InvalidArgument, "invalid asset seed")
		}
	}
	if !readUUIDs(
		[]string{req.GetOperationId(), req.GetProjectId(), req.GetCanvasId(), req.GetOrgId(), req.GetScopeId()},
		[]*uuid.UUID{&input.OperationID, &input.ProjectID, &input.CanvasID, &input.OrgID, &input.ScopeID},
	) || !input.Valid() {
		return nil, status.Error(codes.InvalidArgument, "invalid project registration")
	}
	state, err := action(ctx, input)
	if err != nil {
		return nil, lifecycleError(err)
	}
	out := &pb.ProjectRegistrationReceipt{OperationId: input.OperationID.String(), ProjectId: input.ProjectID.String(), CanvasId: input.CanvasID.String()}
	switch state {
	case app.ProjectRegistered:
		out.Status = pb.ProjectRegistrationStatus_PROJECT_REGISTRATION_STATUS_CREATED
	case app.ProjectAborted:
		out.Status = pb.ProjectRegistrationStatus_PROJECT_REGISTRATION_STATUS_ABORTED
	default:
		return nil, lifecycleError(nil)
	}
	return out, nil
}

// InvalidateAuthority records Backend version changes for subsequent Canvas writes.
func (s *LifecycleServer) InvalidateAuthority(ctx context.Context, req *pb.AuthorityInvalidationRequest) (*pb.AuthorityInvalidationReceipt, error) {
	if err := authenticateInternalCanvas(ctx, s.token, lifecycleAudience); err != nil {
		return nil, err
	}
	eventID, err := uuid.Parse(req.GetEventId())
	if err != nil || eventID == uuid.Nil {
		return nil, status.Error(codes.InvalidArgument, "invalid Canvas invalidation event")
	}
	if len(req.GetVersions()) > 64 {
		return nil, status.Error(codes.InvalidArgument, "too many Canvas authority versions")
	}
	versions := make([]app.AuthorityVersion, 0, len(req.GetVersions()))
	for _, version := range req.GetVersions() {
		id, err := uuid.Parse(version.GetSubjectId())
		if err != nil {
			return nil, status.Error(codes.InvalidArgument, "invalid Canvas authority subject")
		}
		versions = append(versions, app.AuthorityVersion{Kind: version.GetKind(), Subject: id, Revision: version.GetRevision()})
	}
	if err := s.store.InvalidateAuthority(ctx, eventID, versions); err != nil {
		return nil, lifecycleError(err)
	}
	if s.onInvalidate != nil {
		s.onInvalidate()
	}
	return &pb.AuthorityInvalidationReceipt{EventId: eventID.String()}, nil
}

// PrepareAssetPurge establishes the Canvas fence for an asset before removal.
func (s *LifecycleServer) PrepareAssetPurge(ctx context.Context, req *pb.AssetPurgeRequest) (*pb.AssetPurgeReceipt, error) {
	return s.purge(ctx, req, s.store.PrepareAssetPurge)
}

// CancelAssetPurge releases the fence for a cancelled removal.
func (s *LifecycleServer) CancelAssetPurge(ctx context.Context, req *pb.AssetPurgeRequest) (*pb.AssetPurgeReceipt, error) {
	return s.purge(ctx, req, s.store.CancelAssetPurge)
}

// CompleteAssetPurge records that Media finished removing the asset.
func (s *LifecycleServer) CompleteAssetPurge(ctx context.Context, req *pb.AssetPurgeRequest) (*pb.AssetPurgeReceipt, error) {
	return s.purge(ctx, req, s.store.CompleteAssetPurge)
}

func (s *LifecycleServer) purge(ctx context.Context, req *pb.AssetPurgeRequest, action func(context.Context, canvascontract.AssetPurge) (canvascontract.AssetPurgeState, error)) (*pb.AssetPurgeReceipt, error) {
	if err := authenticateInternalCanvas(ctx, s.token, lifecycleAudience); err != nil {
		return nil, err
	}
	input := canvascontract.AssetPurge{Revision: req.GetAssetRevision()}
	if !readUUIDs([]string{req.GetAssetId(), req.GetPurgeId()}, []*uuid.UUID{&input.AssetID, &input.PurgeID}) || input.Revision < 1 {
		return nil, status.Error(codes.InvalidArgument, "invalid Canvas asset purge")
	}
	state, err := action(ctx, input)
	out := &pb.AssetPurgeReceipt{AssetId: input.AssetID.String(), PurgeId: input.PurgeID.String(), AssetRevision: input.Revision}
	if errors.Is(err, canvascontract.ErrAssetPurgeInUse) {
		out.Status = pb.AssetPurgeStatus_ASSET_PURGE_STATUS_IN_USE
		return out, nil
	}
	if err != nil {
		return nil, lifecycleError(err)
	}
	switch state {
	case canvascontract.AssetPurgePrepared:
		out.Status = pb.AssetPurgeStatus_ASSET_PURGE_STATUS_PREPARED
	case canvascontract.AssetPurgeCancelled:
		out.Status = pb.AssetPurgeStatus_ASSET_PURGE_STATUS_CANCELLED
	case canvascontract.AssetPurgeCompleted:
		out.Status = pb.AssetPurgeStatus_ASSET_PURGE_STATUS_PURGED
	default:
		return nil, lifecycleError(nil)
	}
	return out, nil
}

func lifecycleError(err error) error {
	if errors.Is(err, app.ErrServiceConflict) || errors.Is(err, canvascontract.ErrAssetFenced) {
		return status.Error(codes.FailedPrecondition, "Canvas lifecycle command conflicts with durable state")
	}
	return status.Error(codes.Unavailable, "Canvas lifecycle command could not be confirmed")
}

// LifecycleClient attaches only the Backend-to-Canvas credential.
type LifecycleClient struct {
	conn   *grpc.ClientConn
	Client pb.CanvasLifecycleClient
}

// NewLifecycleClient connects Backend to the authenticated Canvas lifecycle RPCs.
func NewLifecycleClient(origin, token string) (*LifecycleClient, error) {
	conn, err := newInternalCanvasConn(origin, token)
	if err != nil {
		return nil, err
	}
	return &LifecycleClient{
		conn:   conn,
		Client: pb.NewCanvasLifecycleClient(lifecycleConn{ClientConn: conn, token: token}),
	}, nil
}

// Close releases the lifecycle client connection.
func (c *LifecycleClient) Close() error { return c.conn.Close() }

// ReadDocumentBinding resolves the stored Canvas document location.
func (c *LifecycleClient) ReadDocumentBinding(ctx context.Context, canvasID uuid.UUID) (app.Location, error) {
	binding, err := c.ReadDocumentMetadata(ctx, canvasID)
	return binding.Location, err
}

// HasDocument confirms that a live Canvas belongs to the supplied project and scope.
func (c *LifecycleClient) HasDocument(ctx context.Context, project, scope, canvas uuid.UUID) (bool, error) {
	binding, err := c.ReadDocumentBinding(ctx, canvas)
	if errors.Is(err, app.ErrNotFound) {
		return false, nil
	}
	return err == nil && binding.ProjectID == project && binding.ScopeID == scope, err
}

// ReadDocumentMetadata returns the document binding, timestamps, and current revision.
func (c *LifecycleClient) ReadDocumentMetadata(ctx context.Context, canvasID uuid.UUID) (app.DocumentBinding, error) {
	return c.ReadMutationBinding(ctx, canvasID, false)
}

// ReadMutationBinding includes a tombstone only when resolving delete retries.
func (c *LifecycleClient) ReadMutationBinding(ctx context.Context, canvasID uuid.UUID, deleted bool) (app.DocumentBinding, error) {
	var binding app.DocumentBinding
	out, err := c.Client.GetDocumentBinding(ctx, &pb.DocumentBindingRequest{CanvasId: canvasID.String(), IncludeDeleted: deleted})
	if status.Code(err) == codes.NotFound {
		return binding, app.ErrNotFound
	}
	if err != nil {
		return binding, err
	}
	if !readUUIDs([]string{out.GetCanvasId(), out.GetProjectId(), out.GetScopeId()}, []*uuid.UUID{&binding.CanvasID, &binding.ProjectID, &binding.ScopeID}) ||
		binding.CanvasID != canvasID || out.GetRevision() < 1 || out.GetCreatedAtUnixMicros() < 1 || out.GetUpdatedAtUnixMicros() < out.GetCreatedAtUnixMicros() {
		return binding, app.ErrServiceConflict
	}
	binding.Revision = out.GetRevision()
	binding.CreatedAt = time.UnixMicro(out.GetCreatedAtUnixMicros()).UTC()
	binding.UpdatedAt = time.UnixMicro(out.GetUpdatedAtUnixMicros()).UTC()
	return binding, nil
}

// RegisterProject submits the original operation ID to create or replay a Canvas binding.
func (c *LifecycleClient) RegisterProject(ctx context.Context, input app.ProjectRegistration) (app.ProjectRegistrationState, error) {
	return lifecycleProject(ctx, input, c.Client.RegisterProject)
}

// AbortProject cancels the original Canvas registration.
func (c *LifecycleClient) AbortProject(ctx context.Context, input app.ProjectRegistration) (app.ProjectRegistrationState, error) {
	return lifecycleProject(ctx, input, c.Client.AbortProject)
}

func lifecycleProject(ctx context.Context, input app.ProjectRegistration, action func(context.Context, *pb.ProjectRegistrationRequest, ...grpc.CallOption) (*pb.ProjectRegistrationReceipt, error)) (app.ProjectRegistrationState, error) {
	if !input.Valid() {
		return "", app.ErrServiceConflict
	}
	var seed *pb.AssetSeed
	if s := input.Seed; s != nil {
		seed = &pb.AssetSeed{ActorId: s.ActorID.String(), Key: s.Key.String(), Kind: s.Kind, TemplateKey: s.TemplateKey, RequestHash: s.RequestHash}
	}
	out, err := action(ctx, &pb.ProjectRegistrationRequest{AssetSeed: seed,
		OperationId: input.OperationID.String(), ProjectId: input.ProjectID.String(), CanvasId: input.CanvasID.String(),
		OrgId: input.OrgID.String(), ScopeId: input.ScopeID.String(), Name: input.Name,
	})
	if err != nil {
		return "", err
	}
	if out.GetOperationId() != input.OperationID.String() || out.GetProjectId() != input.ProjectID.String() || out.GetCanvasId() != input.CanvasID.String() {
		return "", app.ErrServiceConflict
	}
	switch out.GetStatus() {
	case pb.ProjectRegistrationStatus_PROJECT_REGISTRATION_STATUS_CREATED:
		return app.ProjectRegistered, nil
	case pb.ProjectRegistrationStatus_PROJECT_REGISTRATION_STATUS_ABORTED:
		return app.ProjectAborted, nil
	default:
		return "", app.ErrServiceConflict
	}
}

// PrepareAssetPurge asks Canvas to fence an asset before deletion.
func (c *LifecycleClient) PrepareAssetPurge(ctx context.Context, input canvascontract.AssetPurge) (canvascontract.AssetPurgeState, error) {
	return lifecycleAsset(ctx, input, c.Client.PrepareAssetPurge)
}

// CancelAssetPurge asks Canvas to release a pending purge fence.
func (c *LifecycleClient) CancelAssetPurge(ctx context.Context, input canvascontract.AssetPurge) (canvascontract.AssetPurgeState, error) {
	return lifecycleAsset(ctx, input, c.Client.CancelAssetPurge)
}

// CompleteAssetPurge records Media removal in Canvas.
func (c *LifecycleClient) CompleteAssetPurge(ctx context.Context, input canvascontract.AssetPurge) (canvascontract.AssetPurgeState, error) {
	return lifecycleAsset(ctx, input, c.Client.CompleteAssetPurge)
}

func lifecycleAsset(ctx context.Context, input canvascontract.AssetPurge, action func(context.Context, *pb.AssetPurgeRequest, ...grpc.CallOption) (*pb.AssetPurgeReceipt, error)) (canvascontract.AssetPurgeState, error) {
	out, err := action(ctx, &pb.AssetPurgeRequest{AssetId: input.AssetID.String(), PurgeId: input.PurgeID.String(), AssetRevision: input.Revision})
	if err != nil {
		return "", err
	}
	if out.GetAssetId() != input.AssetID.String() || out.GetPurgeId() != input.PurgeID.String() || out.GetAssetRevision() != input.Revision {
		return "", app.ErrServiceConflict
	}
	switch out.GetStatus() {
	case pb.AssetPurgeStatus_ASSET_PURGE_STATUS_PREPARED:
		return canvascontract.AssetPurgePrepared, nil
	case pb.AssetPurgeStatus_ASSET_PURGE_STATUS_CANCELLED:
		return canvascontract.AssetPurgeCancelled, nil
	case pb.AssetPurgeStatus_ASSET_PURGE_STATUS_PURGED:
		return canvascontract.AssetPurgeCompleted, nil
	case pb.AssetPurgeStatus_ASSET_PURGE_STATUS_IN_USE:
		return "", canvascontract.ErrAssetPurgeInUse
	default:
		return "", app.ErrServiceConflict
	}
}

type lifecycleConn struct {
	*grpc.ClientConn
	token string
}

func (c lifecycleConn) Invoke(ctx context.Context, method string, args, reply any, opts ...grpc.CallOption) error {
	ctx, cancel := internalCanvasCredentials(ctx, c.token, lifecycleAudience)
	defer cancel()
	return c.ClientConn.Invoke(ctx, method, args, reply, opts...)
}
