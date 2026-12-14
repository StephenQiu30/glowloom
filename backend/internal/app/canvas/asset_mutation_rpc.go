package canvas

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type mutationService struct {
	notify   func(uuid.UUID)
	db       *gorm.DB
	runtime  app.YjsCommandRuntime
	owner    *pg.Store
	commands *pg.AssetCommandStore
}

// WithMutations attaches only Canvas-owned persistence and its private Yjs runtime.
func (s *LifecycleServer) WithMutations(db *gorm.DB, runtime app.YjsCommandRuntime) *LifecycleServer {
	s.mutations = &mutationService{db: db, runtime: runtime, owner: pg.NewIndependentStore(db, nil), commands: pg.NewAssetCommandStore(db, func(tx *gorm.DB) app.AssetMutationAccess {
		return assetMutationAccess{tx: tx, runtime: runtime, independent: pg.NewIndependentStore(tx, nil)}
	})}
	return s
}

// WithNotifications connects internal commits to the independent live editor.
func (s *LifecycleServer) WithNotifications(notify func(uuid.UUID)) *LifecycleServer {
	s.mutations.notify = notify
	return s
}

// MutateAsset runs a single authorized document change including its durable receipt.
func (s *LifecycleServer) MutateAsset(ctx context.Context, r *pb.MutateAssetRequest) (*pb.MutateAssetResponse, error) {
	if err := authenticateInternalCanvas(ctx, s.token, lifecycleAudience); err != nil {
		return nil, err
	}
	if s.mutations == nil {
		return nil, status.Error(codes.Unavailable, "Canvas mutations unavailable")
	}
	var admission app.AccessAdmission
	var command app.AssetCommandInput
	key, err := uuid.Parse(r.OperationId)
	if err != nil || json.Unmarshal(r.AdmissionJson, &admission) != nil || json.Unmarshal(r.CommandJson, &command) != nil {
		return nil, status.Error(codes.InvalidArgument, "invalid mutation")
	}
	result, err := s.mutations.commands.CommitAssetItem(ctx, admission, key, command)
	if err != nil {
		return nil, lifecycleError(err)
	}
	if result.Status == app.AssetCommandSucceeded && command.Action != app.AssetCommandFavorite && s.mutations.notify != nil {
		s.mutations.notify(result.ID)
	}
	data, err := json.Marshal(result)
	if err != nil {
		return nil, lifecycleError(err)
	}
	return &pb.MutateAssetResponse{ResultJson: data}, nil
}

// ApplyDocumentAsset obtains fresh authority in the caller's transaction. Only
// document-owned operations are sent across the boundary.
func (c *LifecycleClient) ApplyDocumentAsset(ctx context.Context, tx *gorm.DB, actor identity.Principal, facts app.AssetMutationFacts, key uuid.UUID, input app.AssetCommandInput) (app.AssetCommandResult, error) {
	var out app.AssetCommandResult
	admission, err := projectAdmission(ctx, tx, actor, facts.ProjectID, facts.ID)
	if err != nil {
		return out, err
	}
	proof, err := json.Marshal(admission)
	if err != nil {
		return out, err
	}
	command, err := json.Marshal(input)
	if err != nil {
		return out, err
	}
	reply, err := c.Client.MutateAsset(ctx, &pb.MutateAssetRequest{OperationId: key.String(), AdmissionJson: proof, CommandJson: command})
	if err != nil {
		return out, err
	}
	if json.Unmarshal(reply.ResultJson, &out) != nil || out.ID != facts.ID {
		return out, app.ErrServiceConflict
	}
	out.ProjectRevision = facts.ProjectRevision
	if out.Status == app.AssetCommandFailed && out.Code != "" {
		return out, &app.AssetActionError{Code: out.Code}
	}
	if out.Status != app.AssetCommandSucceeded {
		return out, app.ErrServiceConflict
	}
	return out, nil
}

func projectAdmission(ctx context.Context, tx *gorm.DB, actor identity.Principal, project, document uuid.UUID) (app.AccessAdmission, error) {
	access := app.AccessAdmission{Actor: actor, DocumentID: document, ProjectID: project, ExpiresAt: time.Now().Add(5 * time.Second)}
	facts, writable, err := authorizeSocketProject(ctx, tx, actor, project)
	if err != nil {
		return access, err
	}
	access.Writable = writable
	if err := readProjectPresentation(ctx, tx, project, &access.Presentation); err != nil {
		return access, err
	}
	team, err := projectScopeVersions(ctx, tx, actor.ID, actor.ScopeID)
	if err != nil {
		return access, err
	}
	access.Versions, err = app.OrderedAuthorityVersions(append(team, app.AuthorityVersion{Kind: "account", Subject: actor.ID, Revision: actor.CredentialEpoch}, app.AuthorityVersion{Kind: "platform_account", Subject: actor.ID, Revision: actor.PlatformEpoch}, app.AuthorityVersion{Kind: "session", Subject: actor.SessionID, Revision: 1}, app.AuthorityVersion{Kind: "project", Subject: project, Revision: facts.Revision}))
	return access, err
}
