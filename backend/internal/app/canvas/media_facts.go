package canvas

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

type mediaFactReader func(context.Context, identity.Principal, bool, uuid.UUID, []uuid.UUID) ([]media.AssetSummary, error)

// WithMediaFacts provides the owner that resolves project media evidence.
func (s *AuthorityServer) WithMediaFacts(database *gorm.DB) *AuthorityServer {
	s.subjectFacts = subjectReader(database)
	s.mediaFacts = func(ctx context.Context, actor identity.Principal, worker bool, project uuid.UUID, ids []uuid.UUID) ([]media.AssetSummary, error) {
		scopes := mediawire.NewMediaScopeAccess
		if worker {
			scopes = mediawire.NewMediaWorkerScopeAccess
		}
		reader := media.NewAssetQuery(pgmedia.NewScopedStore(database, scopes))
		facts := make([]media.AssetSummary, 0, len(ids))
		for _, id := range ids {
			fact, err := reader.Reference(ctx, mediawire.Actor(actor), project, id)
			if errors.Is(err, media.ErrNotFound) {
				continue
			}
			if err != nil {
				return nil, err
			}
			facts = append(facts, fact)
		}
		return facts, nil
	}
	return s
}

// ResolveMediaFacts returns current media facts for the authorized Canvas operation.
func (s *AuthorityServer) ResolveMediaFacts(ctx context.Context, req *pb.ResolveMediaFactsRequest) (*pb.ResolveMediaFactsResponse, error) {
	if err := s.authenticate(ctx); err != nil {
		return nil, err
	}
	if s.mediaFacts == nil {
		return nil, status.Error(codes.Unavailable, "Canvas media facts unavailable")
	}
	if (len(req.GetAssetIds()) < 1 && req.SubjectId == "") || len(req.GetAssetIds()) > 128 {
		return nil, status.Error(codes.InvalidArgument, "invalid Canvas asset batch")
	}
	ids := make([]uuid.UUID, len(req.GetAssetIds()))
	seen := make(map[uuid.UUID]bool, len(ids))
	for i, raw := range req.GetAssetIds() {
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil || seen[id] {
			return nil, status.Error(codes.InvalidArgument, "invalid Canvas asset identity")
		}
		ids[i], seen[id] = id, true
	}
	var actor identity.Principal
	var project uuid.UUID
	worker := req.GetGrant() != nil
	switch {
	case worker:
		source := req.GetGrant()
		admission, err := s.AuthorizeGrantProject(ctx, source)
		if err != nil {
			return nil, err
		}
		if !admission.GetWritable() || !readUUIDs([]string{admission.GetGrant().GetActorId(), admission.GetOrgId(), admission.GetScopeId(), source.GetProjectId()},
			[]*uuid.UUID{&actor.ID, &actor.OrgID, &actor.ScopeID, &project}) {
			return nil, status.Error(codes.PermissionDenied, "Canvas media project denied")
		}
	case req.GetSocket() != nil && req.GetSocket().GetProjectId() != "":
		source := req.GetSocket()
		admission, err := s.AuthorizeSocket(ctx, source)
		if err != nil {
			return nil, err
		}
		if !admission.GetWritable() || !readUUIDs([]string{admission.GetActorId(), admission.GetOrgId(), admission.GetScopeId(), admission.GetSessionId(), source.GetProjectId()},
			[]*uuid.UUID{&actor.ID, &actor.OrgID, &actor.ScopeID, &actor.SessionID, &project}) {
			return nil, status.Error(codes.PermissionDenied, "Canvas media project denied")
		}
		actor.CredentialEpoch = admission.GetCredentialEpoch()
		actor.PlatformEpoch = admission.GetPlatformEpoch()
	default:
		return nil, status.Error(codes.InvalidArgument, "Canvas media requires a current project admission")
	}
	if req.SubjectId != "" {
		if s.subjectFacts == nil || len(ids) != 0 {
			return nil, status.Error(codes.InvalidArgument, "invalid subject request")
		}
		source, err := s.subjectFacts(ctx, actor, project, req.SubjectId, req.SubjectVersion)
		if err != nil {
			return nil, status.Error(codes.PermissionDenied, "subject unavailable")
		}
		data, err := json.Marshal(source)
		return &pb.ResolveMediaFactsResponse{SubjectJson: data}, err
	}
	facts, err := s.mediaFacts(ctx, actor, worker, project, ids)
	if err != nil {
		return nil, status.Error(codes.Unavailable, "Canvas media fact query failed")
	}
	result := &pb.ResolveMediaFactsResponse{}
	for _, fact := range facts {
		result.Assets = append(result.Assets, &pb.MediaFact{AssetId: fact.ID.String(), Kind: fact.Kind, Revision: fact.Revision, DurationMs: fact.DurationMS})
	}
	return result, nil
}

func (c *AuthorityClient) grantMediaFacts(grant, document, project uuid.UUID) canvas.MediaFactsResolver {
	return func(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]media.AssetSummary, error) {
		return c.readMediaFacts(ctx, project, ids, &pb.ResolveMediaFactsRequest{Caller: &pb.ResolveMediaFactsRequest_Grant{
			Grant: &pb.AuthorizeGrantProjectRequest{GrantId: grant.String(), CanvasId: document.String(), ProjectId: project.String()},
		}})
	}
}

func (c *AuthorityClient) socketMediaFacts(project uuid.UUID, socket *pb.AuthorizeSocketRequest) canvas.MediaFactsResolver {
	return func(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]media.AssetSummary, error) {
		return c.readMediaFacts(ctx, project, ids, &pb.ResolveMediaFactsRequest{Caller: &pb.ResolveMediaFactsRequest_Socket{Socket: socket}})
	}
}

func (c *AuthorityClient) readMediaFacts(ctx context.Context, project uuid.UUID, assets []uuid.UUID, request *pb.ResolveMediaFactsRequest) (map[uuid.UUID]media.AssetSummary, error) {
	records := make(map[uuid.UUID]media.AssetSummary, len(assets))
	for start := 0; start < len(assets); start += 128 {
		batch := assets[start:min(start+128, len(assets))]
		request.AssetIds = make([]string, len(batch))
		for i, id := range batch {
			request.AssetIds[i] = id.String()
		}
		call, cancel := c.credentials(ctx)
		facts, err := c.client.ResolveMediaFacts(call, request)
		cancel()
		if err != nil {
			return nil, err
		}
		for _, fact := range facts.GetAssets() {
			id, err := uuid.Parse(fact.GetAssetId())
			if err != nil || id == uuid.Nil || fact.GetRevision() < 1 {
				return nil, media.ErrUnavailable
			}
			records[id] = media.AssetSummary{ID: id, ProjectID: project, Kind: fact.GetKind(), Revision: fact.GetRevision(), DurationMS: fact.DurationMs}
		}
	}
	return records, nil
}
