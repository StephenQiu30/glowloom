// Package grpc exposes the authenticated Go AgentBusiness gRPC server for
// runtime Skill catalog discovery, pinned bundle loading, and health checks.
package grpc

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	gogrpc "google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	canvaspb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
)

const maxBusinessGRPCBytes = 8 << 20

// SkillCatalogStore provides published and pinned Skill bundles to AgentBusiness gRPC.
type SkillCatalogStore interface {
	ListPublishedCatalogSkills(ctx context.Context, projectID uuid.UUID, entry string) ([]domain.PublishedSkillRecord, error)
	ReadSkill(ctx context.Context, g domain.Grant, id uuid.UUID, version, hash, resource string) (domain.SkillContent, error)
}

// DispatchControlPlane provides Go-owned model catalog resolution, credential unsealing,
// wallet credit freezing, and idempotent settlement to the Agent AI Runtime Gateway.
type DispatchControlPlane interface {
	ValidateProjectEvidenceCandidates(context.Context, *agentpb.ValidateProjectEvidenceCandidatesRequest) (*agentpb.ValidateProjectEvidenceCandidatesResponse, error)
	PrepareProjectEvidenceIndexPage(context.Context, *agentpb.ProjectEvidenceIndexLease) (*agentpb.ProjectEvidenceIndexPage, error)
	CommitProjectEvidenceIndexPage(context.Context, *agentpb.CommitProjectEvidenceIndexPageRequest) (*agentpb.ProjectEvidenceIndexPageResult, error)
	ResolveDispatchPlan(ctx context.Context, req *agentpb.ResolveDispatchPlanRequest) (*agentpb.ResolveDispatchPlanResponse, error)
	SettleDispatch(ctx context.Context, req *agentpb.SettleDispatchRequest) (*agentpb.SettleDispatchResponse, error)
	GetProjectEvidenceIndexContext(ctx context.Context, req *agentpb.ProjectEvidenceIndexContextRequest) (*agentpb.ProjectEvidenceIndexContextResponse, error)
	ResolveProjectEvidenceEmbeddingPlan(ctx context.Context, req *agentpb.ProjectEvidenceEmbeddingPlanRequest) (*agentpb.ResolveDispatchPlanResponse, error)
	SettleProjectEvidenceEmbedding(ctx context.Context, req *agentpb.ProjectEvidenceEmbeddingSettleRequest) (*agentpb.SettleDispatchResponse, error)
}

// ServerOption configures optional capabilities on BusinessServer.
type ServerOption func(*BusinessServer)

// WithDirectCreation registers the ordinary creation callback for the Agent service.
func WithDirectCreation(execute func(context.Context, *agentpb.DirectCreationRequest) (*agentpb.DirectCreationResponse, error)) ServerOption {
	return func(s *BusinessServer) { s.directCreation = execute }
}

// WithDispatchControlPlane attaches the Go AI Gateway control plane to AgentBusiness.
func WithDispatchControlPlane(control DispatchControlPlane) ServerOption {
	return func(s *BusinessServer) {
		s.dispatch = control
	}
}

// BusinessServer implements glowloom.agent.AgentBusinessServer over gRPC.
type BusinessServer struct {
	agentpb.UnimplementedAgentBusinessServer
	skills          SkillCatalogStore
	dispatch        DispatchControlPlane
	canvasAuthority canvaspb.CanvasAuthorityServer
	directCreation  func(context.Context, *agentpb.DirectCreationRequest) (*agentpb.DirectCreationResponse, error)
}

// WithCanvasAuthority registers the Canvas authority service on the internal listener.
func WithCanvasAuthority(authority canvaspb.CanvasAuthorityServer) ServerOption {
	return func(s *BusinessServer) { s.canvasAuthority = authority }
}

// NewBusinessServer constructs an AgentBusiness gRPC handler.
func NewBusinessServer(skills SkillCatalogStore, opts ...ServerOption) *BusinessServer {
	s := &BusinessServer{skills: skills}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// NewServer constructs an authenticated gRPC server hosting AgentBusiness.
func NewServer(skills SkillCatalogStore, businessToken string, opts ...ServerOption) *gogrpc.Server {
	business := NewBusinessServer(skills, opts...)
	authenticate := businessAuthInterceptor(businessToken)
	srv := gogrpc.NewServer(
		gogrpc.MaxRecvMsgSize(maxBusinessGRPCBytes),
		gogrpc.MaxSendMsgSize(maxBusinessGRPCBytes),
		gogrpc.UnaryInterceptor(func(ctx context.Context, req any, info *gogrpc.UnaryServerInfo, handler gogrpc.UnaryHandler) (any, error) {
			if business.canvasAuthority != nil && strings.HasPrefix(info.FullMethod, "/glowloom.canvas.CanvasAuthority/") {
				return handler(ctx, req) // CanvasAuthority authenticates its separate caller credential.
			}
			return authenticate(ctx, req, info, handler)
		}),
	)
	agentpb.RegisterAgentBusinessServer(srv, business)
	if business.canvasAuthority != nil {
		canvaspb.RegisterCanvasAuthorityServer(srv, business.canvasAuthority)
	}
	return srv
}

func businessAuthInterceptor(token string) gogrpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, _ *gogrpc.UnaryServerInfo, handler gogrpc.UnaryHandler) (any, error) {
		if len(token) < 32 {
			return nil, status.Error(codes.Unavailable, "agent business token unconfigured")
		}
		md, ok := metadata.FromIncomingContext(ctx)
		if !ok {
			return nil, status.Error(codes.Unauthenticated, "missing gRPC metadata")
		}
		authValues := md.Get("authorization")
		audValues := md.Get("x-agent-audience")
		if len(authValues) == 0 || len(audValues) == 0 {
			return nil, status.Error(codes.Unauthenticated, "missing service credentials")
		}
		rawAuth := strings.TrimSpace(authValues[0])
		if !strings.HasPrefix(rawAuth, "Bearer ") {
			return nil, status.Error(codes.Unauthenticated, "invalid authorization scheme")
		}
		provided := strings.TrimPrefix(rawAuth, "Bearer ")
		if subtle.ConstantTimeCompare([]byte(provided), []byte(token)) != 1 {
			return nil, status.Error(codes.Unauthenticated, "invalid service token")
		}
		if subtle.ConstantTimeCompare([]byte(strings.TrimSpace(audValues[0])), []byte("agent-business")) != 1 {
			return nil, status.Error(codes.PermissionDenied, "invalid service audience")
		}
		return handler(ctx, req)
	}
}

// CheckHealth confirms the Go AgentBusiness gRPC boundary is serving.
func (s *BusinessServer) CheckHealth(_ context.Context, _ *agentpb.HealthRequest) (*agentpb.HealthResponse, error) {
	return &agentpb.HealthResponse{Status: "ok"}, nil
}

// ExecuteDirectCreation admits an authenticated form command through the Go gateway.
func (s *BusinessServer) ExecuteDirectCreation(ctx context.Context, req *agentpb.DirectCreationRequest) (*agentpb.DirectCreationResponse, error) {
	if s.directCreation == nil {
		return nil, status.Error(codes.Unavailable, "direct creation is unavailable")
	}
	response, err := s.directCreation(ctx, req)
	if err != nil {
		return nil, status.Error(codes.Internal, "direct creation response unavailable")
	}
	return response, nil
}

// ListProjectSkills returns enabled, non-revoked builtin, marketplace, and project Skills from PostgreSQL.
func (s *BusinessServer) ListProjectSkills(ctx context.Context, req *agentpb.ListProjectSkillsRequest) (*agentpb.ListProjectSkillsResponse, error) {
	if s.skills == nil {
		return nil, status.Error(codes.Unavailable, "skill catalog store unavailable")
	}
	var projectID uuid.UUID
	if raw := strings.TrimSpace(req.GetIdentity().GetProjectId()); raw != "" {
		parsed, err := uuid.Parse(raw)
		if err != nil {
			return nil, status.Error(codes.InvalidArgument, "invalid project_id")
		}
		projectID = parsed
	}
	records, err := s.skills.ListPublishedCatalogSkills(ctx, projectID, strings.TrimSpace(req.GetEntry()))
	if err != nil {
		return nil, mapDomainError(err)
	}
	out := make([]*agentpb.ProjectSkillEntry, 0, len(records))
	for _, rec := range records {
		title := rec.Name
		if len(rec.MetadataJSON) > 0 {
			var meta struct {
				Title string `json:"title"`
			}
			if json.Unmarshal(rec.MetadataJSON, &meta) == nil && strings.TrimSpace(meta.Title) != "" {
				title = strings.TrimSpace(meta.Title)
			}
		}
		out = append(out, &agentpb.ProjectSkillEntry{
			SkillId:      rec.SkillID.String(),
			Name:         rec.Name,
			Title:        title,
			Description:  rec.Description,
			Version:      rec.Version,
			ResourceHash: rec.ResourceHash,
			SourceKind:   rec.SourceKind,
			Enabled:      rec.Enabled,
			MetadataJson: rec.MetadataJSON,
			Body:         rec.Body,
			Resources:    rec.Resources,
		})
	}
	return &agentpb.ListProjectSkillsResponse{Skills: out}, nil
}

// LoadSkillBundle loads one pinned Skill bundle authorized by an active execution grant.
func (s *BusinessServer) LoadSkillBundle(ctx context.Context, req *agentpb.LoadSkillBundleRequest) (*agentpb.LoadSkillBundleResponse, error) {
	if s.skills == nil {
		return nil, status.Error(codes.Unavailable, "skill catalog store unavailable")
	}
	skillID, err := uuid.Parse(strings.TrimSpace(req.GetSkillId()))
	if err != nil {
		return nil, status.Error(codes.InvalidArgument, "invalid skill_id")
	}
	rootRunID, err := uuid.Parse(strings.TrimSpace(req.GetRootRunId()))
	if err != nil {
		return nil, status.Error(codes.InvalidArgument, "invalid root_run_id")
	}
	submissionID, err := uuid.Parse(strings.TrimSpace(req.GetSubmissionId()))
	if err != nil {
		return nil, status.Error(codes.InvalidArgument, "invalid submission_id")
	}
	leaseUntil, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(req.GetLeaseUntil()))
	if err != nil {
		return nil, status.Error(codes.InvalidArgument, "invalid lease_until")
	}
	content, err := s.skills.ReadSkill(
		ctx,
		domain.Grant{
			RootRunID:    rootRunID,
			SubmissionID: submissionID,
			ExpiresAt:    leaseUntil,
		},
		skillID,
		req.GetVersion(),
		req.GetResourceHash(),
		"",
	)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return &agentpb.LoadSkillBundleResponse{
		SkillId:      content.SkillID.String(),
		Version:      content.Version,
		ResourceHash: content.ResourceHash,
		Name:         content.Name,
		Description:  content.Description,
		Content:      content.Content,
		Resources:    content.Resources,
	}, nil
}

// ResolveDispatchPlan resolves model routes, unseals credentials, and freezes credits in Go.
func (s *BusinessServer) ResolveDispatchPlan(ctx context.Context, req *agentpb.ResolveDispatchPlanRequest) (*agentpb.ResolveDispatchPlanResponse, error) {
	if s.dispatch == nil {
		return nil, status.Error(codes.Unavailable, "gateway dispatch control plane unavailable")
	}
	return s.dispatch.ResolveDispatchPlan(ctx, req)
}

// SettleDispatch settles or releases frozen credits for an Agent AI Runtime Gateway dispatch.
func (s *BusinessServer) SettleDispatch(ctx context.Context, req *agentpb.SettleDispatchRequest) (*agentpb.SettleDispatchResponse, error) {
	if s.dispatch == nil {
		return nil, status.Error(codes.Unavailable, "gateway dispatch control plane unavailable")
	}
	return s.dispatch.SettleDispatch(ctx, req)
}

// GetProjectEvidenceIndexContext returns current vector-space metadata after Go authorization.
func (s *BusinessServer) GetProjectEvidenceIndexContext(ctx context.Context, req *agentpb.ProjectEvidenceIndexContextRequest) (*agentpb.ProjectEvidenceIndexContextResponse, error) {
	if s.dispatch == nil {
		return nil, status.Error(codes.Unavailable, "gateway dispatch control plane unavailable")
	}
	return s.dispatch.GetProjectEvidenceIndexContext(ctx, req)
}

// ResolveProjectEvidenceEmbeddingPlan admits an embedding against the Go-owned project policy budget.
func (s *BusinessServer) ResolveProjectEvidenceEmbeddingPlan(ctx context.Context, req *agentpb.ProjectEvidenceEmbeddingPlanRequest) (*agentpb.ResolveDispatchPlanResponse, error) {
	if s.dispatch == nil {
		return nil, status.Error(codes.Unavailable, "gateway dispatch control plane unavailable")
	}
	return s.dispatch.ResolveProjectEvidenceEmbeddingPlan(ctx, req)
}

// SettleProjectEvidenceEmbedding validates project ownership before using Go's unique settlement ledger.
func (s *BusinessServer) SettleProjectEvidenceEmbedding(ctx context.Context, req *agentpb.ProjectEvidenceEmbeddingSettleRequest) (*agentpb.SettleDispatchResponse, error) {
	if s.dispatch == nil {
		return nil, status.Error(codes.Unavailable, "gateway dispatch control plane unavailable")
	}
	return s.dispatch.SettleProjectEvidenceEmbedding(ctx, req)
}

func mapDomainError(err error) error {
	switch {
	case errors.Is(err, domain.ErrInvalid):
		return status.Error(codes.InvalidArgument, err.Error())
	case errors.Is(err, domain.ErrNotFound):
		return status.Error(codes.NotFound, err.Error())
	case errors.Is(err, domain.ErrGrant):
		return status.Error(codes.PermissionDenied, err.Error())
	case errors.Is(err, domain.ErrConflict), errors.Is(err, domain.ErrBlocked):
		return status.Error(codes.FailedPrecondition, err.Error())
	default:
		return status.Error(codes.Internal, err.Error())
	}
}

// PrepareProjectEvidenceIndexPage serves settled vectors for a live indexing lease.
func (s *BusinessServer) PrepareProjectEvidenceIndexPage(ctx context.Context, req *agentpb.ProjectEvidenceIndexLease) (*agentpb.ProjectEvidenceIndexPage, error) {
	if s.dispatch == nil {
		return nil, status.Error(codes.Unavailable, "project evidence control plane unavailable")
	}
	return s.dispatch.PrepareProjectEvidenceIndexPage(ctx, req)
}

// CommitProjectEvidenceIndexPage acknowledges writes after the Go fence is rechecked.
func (s *BusinessServer) CommitProjectEvidenceIndexPage(ctx context.Context, req *agentpb.CommitProjectEvidenceIndexPageRequest) (*agentpb.ProjectEvidenceIndexPageResult, error) {
	if s.dispatch == nil {
		return nil, status.Error(codes.Unavailable, "project evidence control plane unavailable")
	}
	return s.dispatch.CommitProjectEvidenceIndexPage(ctx, req)
}

// ValidateProjectEvidenceCandidates verifies vector IDs without returning source text.
func (s *BusinessServer) ValidateProjectEvidenceCandidates(ctx context.Context, req *agentpb.ValidateProjectEvidenceCandidatesRequest) (*agentpb.ValidateProjectEvidenceCandidatesResponse, error) {
	if s.dispatch == nil {
		return nil, status.Error(codes.Unavailable, "project evidence control plane unavailable")
	}
	return s.dispatch.ValidateProjectEvidenceCandidates(ctx, req)
}
