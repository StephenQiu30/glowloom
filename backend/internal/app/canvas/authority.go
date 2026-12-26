package canvas

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/keepalive"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	agent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvaslive "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/websocket"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	identitydomain "github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
)

const authorityAudience = "canvas-authority"

// GrantResolver reads the admitted Run and scope from a Canvas grant.
type GrantResolver interface {
	ResolveCanvasGrant(context.Context, uuid.UUID) (agent.Grant, error)
}

// AuthorityServer exposes Backend access checks to the Canvas service.
type AuthorityServer struct {
	pb.UnimplementedCanvasAuthorityServer
	grants       GrantResolver
	socket       canvaslive.Authorize
	project      ProjectSocketAuthority
	grantProject GrantProjectAuthority
	subjectFacts subjectFactReader
	mediaFacts   mediaFactReader
	token        string
	secure       bool
}

// NewAuthorityServer configures grant and socket verification for the Canvas service.
func NewAuthorityServer(grants GrantResolver, socket canvaslive.Authorize, token, origin string) *AuthorityServer {
	return &AuthorityServer{grants: grants, socket: socket, token: token, secure: strings.HasPrefix(origin, "https://")}
}

// WithProjectSocketAuthority installs the project-aware socket admission check.
func (s *AuthorityServer) WithProjectSocketAuthority(project ProjectSocketAuthority) *AuthorityServer {
	s.project = project
	return s
}

// WithGrantProjectAuthority installs the project-aware Agent grant check.
func (s *AuthorityServer) WithGrantProjectAuthority(project GrantProjectAuthority) *AuthorityServer {
	s.grantProject = project
	return s
}

func (s *AuthorityServer) authenticate(ctx context.Context) error {
	return authenticateInternalCanvas(ctx, s.token, authorityAudience)
}

func authenticateInternalCanvas(ctx context.Context, token, requiredAudience string) error {
	md, _ := metadata.FromIncomingContext(ctx)
	auth, audience := md.Get("authorization"), md.Get("x-glowloom-audience")
	if len(token) < 32 || len(auth) != 1 || len(audience) != 1 || audience[0] != requiredAudience || subtle.ConstantTimeCompare([]byte(auth[0]), []byte("Bearer "+token)) != 1 {
		return status.Error(codes.Unauthenticated, "internal Canvas credentials required")
	}
	return nil
}

// ResolveGrant returns the scoped grant identified by an authenticated Canvas request.
func (s *AuthorityServer) ResolveGrant(ctx context.Context, in *pb.ResolveGrantRequest) (*pb.ResolveGrantResponse, error) {
	if err := s.authenticate(ctx); err != nil {
		return nil, err
	}
	id, err := uuid.Parse(in.GetGrantId())
	if err != nil || id == uuid.Nil {
		return nil, status.Error(codes.Unauthenticated, "Canvas grant required")
	}
	grant, err := s.grants.ResolveCanvasGrant(ctx, id)
	if err != nil {
		if errors.Is(err, agent.ErrGrant) || errors.Is(err, agent.ErrNotFound) || errors.Is(err, agent.ErrTerminal) || errors.Is(err, agent.ErrBlocked) || errors.Is(err, identity.ErrForbidden) {
			return nil, status.Error(codes.PermissionDenied, "Canvas grant is no longer authorized")
		}
		return nil, status.Error(codes.Unavailable, "Canvas grant could not be verified")
	}
	if grant.Scope.CanvasID == nil {
		return nil, status.Error(codes.PermissionDenied, "Canvas grant has no target")
	}
	return &pb.ResolveGrantResponse{
		GrantId: grant.GrantID.String(), RunId: grant.RootRunID.String(), SubmissionId: grant.SubmissionID.String(),
		OwnerEpoch: grant.OwnerEpoch, AuthorizationRevision: grant.AuthorizationRevision, ExpiresAtUnixMillis: grant.ExpiresAt.UnixMilli(),
		ActorId: grant.Scope.ActorID.String(), OrgId: grant.Scope.OrgID.String(), ScopeId: grant.Scope.ScopeID.String(),
		ProjectId: grant.Scope.ProjectID.String(), CanvasId: grant.Scope.CanvasID.String(),
	}, nil
}

// AuthorizeSocket checks browser credentials and returns the current Canvas admission.
func (s *AuthorityServer) AuthorizeSocket(ctx context.Context, in *pb.AuthorizeSocketRequest) (*pb.AuthorizeSocketResponse, error) {
	if err := s.authenticate(ctx); err != nil {
		return nil, err
	}
	id, idErr := uuid.Parse(in.GetCanvasId())
	scope, scopeErr := uuid.Parse(in.GetScopeId())
	if idErr != nil || scopeErr != nil || id == uuid.Nil || scope == uuid.Nil || in.GetAccessToken() == "" || in.GetCsrfCookie() == "" {
		return nil, status.Error(codes.Unauthenticated, "current Canvas session required")
	}
	req := &http.Request{Header: make(http.Header)}
	req.Header.Set("Origin", in.GetOrigin())
	identityhttp.SetSocketAccessCredentials(req, s.secure, in.GetAccessToken(), in.GetCsrfCookie())
	var access canvas.AccessAdmission
	var err error
	if in.GetProjectId() != "" {
		project, parseErr := uuid.Parse(in.GetProjectId())
		if parseErr != nil || project == uuid.Nil {
			return nil, status.Error(codes.InvalidArgument, "Canvas project required")
		}
		if s.project == nil {
			return nil, status.Error(codes.Unavailable, "Canvas project authority unavailable")
		}
		access, err = s.project(ctx, req, id, project, scope, in.GetCsrfToken())
	} else {
		access.Actor, access.Writable, err = s.socket(ctx, req, id, scope, in.GetCsrfToken())
	}
	if err != nil {
		if errors.Is(err, canvas.ErrNotFound) {
			return nil, status.Error(codes.NotFound, "Canvas unavailable")
		}
		if errors.Is(err, identity.ErrForbidden) {
			return nil, status.Error(codes.PermissionDenied, "Canvas session forbidden")
		}
		if errors.Is(err, identity.ErrAccessExpired) {
			st, detailErr := status.New(codes.Unauthenticated, "Canvas access expired").WithDetails(&errdetails.ErrorInfo{Reason: "ACCESS_EXPIRED", Domain: authorityAudience})
			if detailErr == nil {
				return nil, st.Err()
			}
		}
		if errors.Is(err, identity.ErrSessionInvalid) {
			return nil, status.Error(codes.Unauthenticated, "Canvas session invalid")
		}
		return nil, status.Error(codes.Unavailable, "Canvas session could not be verified")
	}
	actor := access.Actor
	out := &pb.AuthorizeSocketResponse{ActorId: actor.ID.String(), OrgId: actor.OrgID.String(), ScopeId: actor.ScopeID.String(), SessionId: actor.SessionID.String(), CredentialEpoch: actor.CredentialEpoch, PlatformEpoch: actor.PlatformEpoch, PlatformRole: actor.PlatformRole, LoginName: actor.LoginName, DisplayName: actor.DisplayName, Role: string(actor.Role), Writable: access.Writable}
	if in.GetProjectId() != "" {
		out.ExpiresAtUnixMillis = access.ExpiresAt.UnixMilli()
		out.MainCanvasId = access.Presentation.MainCanvasID.String()
		out.ProjectName = access.Presentation.Name
		out.ProjectOwnerName = access.Presentation.OwnerName
		out.ProjectArchived = access.Presentation.Archived
		for _, version := range access.Versions {
			out.Versions = append(out.Versions, &pb.AuthorityVersion{Kind: version.Kind, SubjectId: version.Subject.String(), Revision: version.Revision})
		}
	}
	return out, nil
}

// AuthorityClient calls the authenticated Backend authority RPCs.
type AuthorityClient struct {
	conn   *grpc.ClientConn
	client pb.CanvasAuthorityClient
	token  string
}

// NewAuthorityClient configures the connection and credential for Backend authority.
func NewAuthorityClient(origin, token string) (*AuthorityClient, error) {
	conn, err := newInternalCanvasConn(origin, token)
	if err != nil {
		return nil, err
	}
	return &AuthorityClient{conn: conn, client: pb.NewCanvasAuthorityClient(conn), token: token}, nil
}

// InternalKeepalive accepts the 30-second idle pings sent in both directions
// between the Canvas lifecycle and Backend authority clients.
func InternalKeepalive() grpc.ServerOption {
	return grpc.KeepaliveEnforcementPolicy(keepalive.EnforcementPolicy{
		MinTime:             10 * time.Second,
		PermitWithoutStream: true,
	})
}

func newInternalCanvasConn(origin, token string) (*grpc.ClientConn, error) {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || len(token) < 32 {
		return nil, fmt.Errorf("internal Canvas connections require a gRPC origin and a dedicated token")
	}
	var transport credentials.TransportCredentials
	switch u.Scheme {
	case "grpc":
		transport = insecure.NewCredentials()
	case "grpcs":
		transport = credentials.NewTLS(&tls.Config{MinVersion: tls.VersionTLS12})
	default:
		return nil, fmt.Errorf("invalid Canvas authority transport")
	}
	return grpc.NewClient(
		u.Host,
		grpc.WithTransportCredentials(transport),
		grpc.WithKeepaliveParams(keepalive.ClientParameters{
			Time:                30 * time.Second,
			Timeout:             10 * time.Second,
			PermitWithoutStream: true,
		}),
	)
}

// Close releases the authority client connection.
func (c *AuthorityClient) Close() error { return c.conn.Close() }

func (c *AuthorityClient) credentials(ctx context.Context) (context.Context, context.CancelFunc) {
	return internalCanvasCredentials(ctx, c.token, authorityAudience)
}

func internalCanvasCredentials(ctx context.Context, token, audience string) (context.Context, context.CancelFunc) {
	ctx = metadata.NewOutgoingContext(ctx, metadata.Pairs("authorization", "Bearer "+token, "x-glowloom-audience", audience))
	return context.WithTimeout(ctx, 5*time.Second)
}

// ResolveCanvasGrant reads the scoped grant from Backend.
func (c *AuthorityClient) ResolveCanvasGrant(ctx context.Context, id uuid.UUID) (agent.Grant, error) {
	ctx, cancel := c.credentials(ctx)
	defer cancel()
	out, err := c.client.ResolveGrant(ctx, &pb.ResolveGrantRequest{GrantId: id.String()})
	if err != nil {
		return agent.Grant{}, err
	}
	return readGrant(out, id)
}

func readGrant(out *pb.ResolveGrantResponse, id uuid.UUID) (agent.Grant, error) {
	if out == nil {
		return agent.Grant{}, agent.ErrGrant
	}
	var grant agent.Grant
	canvasID := uuid.Nil
	if !readUUIDs([]string{out.GrantId, out.RunId, out.SubmissionId, out.ActorId, out.OrgId, out.ScopeId, out.ProjectId, out.CanvasId}, []*uuid.UUID{&grant.GrantID, &grant.RootRunID, &grant.SubmissionID, &grant.Scope.ActorID, &grant.Scope.OrgID, &grant.Scope.ScopeID, &grant.Scope.ProjectID, &canvasID}) || grant.GrantID != id {
		return grant, agent.ErrGrant
	}
	grant.Scope.CanvasID = &canvasID
	grant.OwnerEpoch, grant.AuthorizationRevision, grant.ExpiresAt = out.OwnerEpoch, out.AuthorizationRevision, time.UnixMilli(out.ExpiresAtUnixMillis)
	return grant, nil
}

// AuthorizeGrantProject rechecks an Agent grant against a Canvas project and document.
func (s *AuthorityServer) AuthorizeGrantProject(ctx context.Context, req *pb.AuthorizeGrantProjectRequest) (*pb.AuthorizeGrantProjectResponse, error) {
	if err := s.authenticate(ctx); err != nil {
		return nil, err
	}
	if s.grantProject == nil || s.grants == nil {
		return nil, status.Error(codes.Unavailable, "Canvas grant project authority unavailable")
	}
	var grantID, documentID, projectID uuid.UUID
	if !readUUIDs([]string{req.GetGrantId(), req.GetCanvasId(), req.GetProjectId()}, []*uuid.UUID{&grantID, &documentID, &projectID}) {
		return nil, status.Error(codes.InvalidArgument, "Canvas grant and target required")
	}
	request := &pb.ResolveGrantRequest{GrantId: grantID.String()}
	snapshot, err := s.ResolveGrant(ctx, request)
	if err != nil {
		return nil, err
	}
	grant, err := readGrant(snapshot, grantID)
	if err != nil || grant.Scope.CanvasID == nil || *grant.Scope.CanvasID != documentID {
		return nil, status.Error(codes.PermissionDenied, "Canvas grant target forbidden")
	}
	admission, err := s.grantProject(ctx, grant, projectID)
	if err != nil {
		if errors.Is(err, agent.ErrGrant) || errors.Is(err, identity.ErrForbidden) || errors.Is(err, canvas.ErrNotFound) {
			return nil, status.Error(codes.PermissionDenied, "Canvas grant project forbidden")
		}
		return nil, status.Error(codes.Unavailable, "Canvas grant project could not be verified")
	}
	// A separately committed Agent control action can invalidate the proof
	// while the project authority obtains its own transaction locks.
	current, err := s.ResolveGrant(ctx, request)
	if err != nil {
		return nil, err
	}
	if current.AuthorizationRevision != snapshot.AuthorizationRevision || current.OwnerEpoch != snapshot.OwnerEpoch || current.SubmissionId != snapshot.SubmissionId {
		return nil, status.Error(codes.PermissionDenied, "Canvas execution changed")
	}
	result := &pb.AuthorizeGrantProjectResponse{
		Grant: snapshot, OrgId: admission.Actor.OrgID.String(), ScopeId: admission.Actor.ScopeID.String(),
		Writable: admission.Writable, MainCanvasId: admission.Presentation.MainCanvasID.String(),
		ProjectName: admission.Presentation.Name, ProjectOwnerName: admission.Presentation.OwnerName, ProjectArchived: admission.Presentation.Archived,
	}
	for _, version := range admission.Versions {
		result.Versions = append(result.Versions, &pb.AuthorityVersion{Kind: version.Kind, SubjectId: version.Subject.String(), Revision: version.Revision})
	}
	return result, nil
}

// AuthorizeGrantProject asks Backend for the grant and current project admission.
func (c *AuthorityClient) AuthorizeGrantProject(ctx context.Context, id, documentID, projectID uuid.UUID) (agent.Grant, canvas.AccessAdmission, error) {
	ctx, cancel := c.credentials(ctx)
	defer cancel()
	result, err := c.client.AuthorizeGrantProject(ctx, &pb.AuthorizeGrantProjectRequest{GrantId: id.String(), CanvasId: documentID.String(), ProjectId: projectID.String()})
	if err != nil {
		if status.Code(err) == codes.PermissionDenied || status.Code(err) == codes.Unauthenticated {
			err = agent.ErrGrant
		}
		return agent.Grant{}, canvas.AccessAdmission{}, err
	}
	grant, err := readGrant(result.GetGrant(), id)
	if err != nil || grant.Scope.CanvasID == nil || *grant.Scope.CanvasID != documentID || !grant.ExpiresAt.After(time.Now()) {
		return agent.Grant{}, canvas.AccessAdmission{}, agent.ErrGrant
	}
	access := canvas.AccessAdmission{
		Actor:      identity.Principal{ID: grant.Scope.ActorID},
		DocumentID: documentID, ProjectID: projectID, ExpiresAt: grant.ExpiresAt, Writable: result.Writable,
		Presentation: canvas.ProjectPresentation{Name: result.ProjectName, OwnerName: result.ProjectOwnerName, Archived: result.ProjectArchived},
	}
	if !readUUIDs([]string{result.OrgId, result.ScopeId, result.MainCanvasId}, []*uuid.UUID{&access.Actor.OrgID, &access.Actor.ScopeID, &access.Presentation.MainCanvasID}) {
		return agent.Grant{}, canvas.AccessAdmission{}, agent.ErrGrant
	}
	access.Versions, err = readAuthorityVersions(result.Versions)
	access.SubjectFacts = c.subjectResolver(&pb.ResolveMediaFactsRequest_Grant{Grant: &pb.AuthorizeGrantProjectRequest{GrantId: id.String(), CanvasId: documentID.String(), ProjectId: projectID.String()}}, nil)
	access.MediaFacts = c.grantMediaFacts(id, documentID, projectID)
	return grant, access, err
}

// AuthorizeSocket asks Backend to verify a browser Canvas request.
func (c *AuthorityClient) AuthorizeSocket(ctx context.Context, r *http.Request, canvasID, scopeID uuid.UUID, csrf string) (identity.Principal, bool, error) {
	admission, err := c.authorizeSocket(ctx, r, canvasID, uuid.Nil, scopeID, csrf)
	return admission.Actor, admission.Writable, err
}

// AuthorizeProjectSocket verifies a browser Canvas request against its project.
func (c *AuthorityClient) AuthorizeProjectSocket(ctx context.Context, r *http.Request, canvasID, projectID, scopeID uuid.UUID, csrf string) (canvas.AccessAdmission, error) {
	if projectID == uuid.Nil {
		return canvas.AccessAdmission{}, canvas.ErrNotFound
	}
	return c.authorizeSocket(ctx, r, canvasID, projectID, scopeID, csrf)
}

func (c *AuthorityClient) authorizeSocket(ctx context.Context, r *http.Request, canvasID, projectID, scopeID uuid.UUID, csrf string) (canvas.AccessAdmission, error) {
	origin := r.Header.Get("Origin")
	access, csrfCookie, err := identityhttp.SocketAccessCredentials(r, strings.HasPrefix(origin, "https://"))
	if err != nil {
		return canvas.AccessAdmission{}, err
	}
	ctx, cancel := c.credentials(ctx)
	defer cancel()
	req := &pb.AuthorizeSocketRequest{CanvasId: canvasID.String(), ScopeId: scopeID.String(), AccessToken: access, CsrfCookie: csrfCookie, CsrfToken: csrf, Origin: origin}
	if projectID != uuid.Nil {
		req.ProjectId = projectID.String()
	}
	out, err := c.client.AuthorizeSocket(ctx, req)
	if err != nil {
		switch status.Code(err) {
		case codes.NotFound:
			return canvas.AccessAdmission{}, canvas.ErrNotFound
		case codes.Unauthenticated:
			for _, detail := range status.Convert(err).Details() {
				if info, ok := detail.(*errdetails.ErrorInfo); ok && info.Domain == authorityAudience && info.Reason == "ACCESS_EXPIRED" {
					return canvas.AccessAdmission{}, identity.ErrAccessExpired
				}
			}
			return canvas.AccessAdmission{}, identity.ErrSessionInvalid
		case codes.PermissionDenied:
			return canvas.AccessAdmission{}, identity.ErrForbidden
		default:
			return canvas.AccessAdmission{}, fmt.Errorf("canvas authorization unavailable: %w", err)
		}
	}
	actor := identity.Principal{CredentialEpoch: out.CredentialEpoch, PlatformEpoch: out.PlatformEpoch, PlatformRole: out.PlatformRole, LoginName: out.LoginName, DisplayName: out.DisplayName, Role: identitydomain.Role(out.Role)}
	if !readUUIDs([]string{out.ActorId, out.OrgId, out.ScopeId, out.SessionId}, []*uuid.UUID{&actor.ID, &actor.OrgID, &actor.ScopeID, &actor.SessionID}) || actor.ScopeID != scopeID {
		return canvas.AccessAdmission{}, identity.ErrForbidden
	}
	admission := canvas.AccessAdmission{Actor: actor, ProjectID: projectID, DocumentID: canvasID, Writable: out.Writable}
	if projectID == uuid.Nil {
		return admission, nil
	}
	admission.ExpiresAt = time.UnixMilli(out.ExpiresAtUnixMillis)
	if !admission.ExpiresAt.After(time.Now()) {
		return canvas.AccessAdmission{}, identity.ErrAccessExpired
	}
	main, err := uuid.Parse(out.MainCanvasId)
	if err != nil || main == uuid.Nil {
		return canvas.AccessAdmission{}, canvas.ErrNotFound
	}
	admission.Presentation = canvas.ProjectPresentation{MainCanvasID: main, Name: out.ProjectName, OwnerName: out.ProjectOwnerName, Archived: out.ProjectArchived}
	admission.Versions, err = readAuthorityVersions(out.Versions)
	admission.SubjectFacts = c.subjectResolver(nil, req)
	admission.MediaFacts = c.socketMediaFacts(projectID, req)
	return admission, err
}

func readAuthorityVersions(source []*pb.AuthorityVersion) ([]canvas.AuthorityVersion, error) {
	var versions []canvas.AuthorityVersion
	for _, version := range source {
		subject, err := uuid.Parse(version.GetSubjectId())
		if err != nil {
			return nil, identity.ErrForbidden
		}
		versions = append(versions, canvas.AuthorityVersion{Kind: version.GetKind(), Subject: subject, Revision: version.GetRevision()})
	}
	return canvas.OrderedAuthorityVersions(versions)
}

func readUUIDs(values []string, targets []*uuid.UUID) bool {
	for i, raw := range values {
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil {
			return false
		}
		*targets[i] = id
	}
	return true
}
