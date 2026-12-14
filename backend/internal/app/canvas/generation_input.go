package canvas

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	domain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
)

type generationInputStore interface {
	ReadGenerationInput(context.Context, uuid.UUID, uuid.UUID, domain.InputSource, prompt.CanvasRevisionPolicy) (prompt.CanvasInput, error)
}

// GetGenerationInput serves Backend's authenticated, project-scoped generation reads.
func (s *LifecycleServer) GetGenerationInput(ctx context.Context, r *pb.GetGenerationInputRequest) (*pb.GetGenerationInputResponse, error) {
	if err := authenticateInternalCanvas(ctx, s.token, lifecycleAudience); err != nil {
		return nil, err
	}
	var scope, project uuid.UUID
	source := domain.InputSource{Kind: "canvas_input", CanvasRevision: r.GetCanvasRevision(), InputRevision: r.GetInputRevision()}
	invalid := status.Error(codes.InvalidArgument, "invalid generation source")
	if !readUUIDs([]string{r.GetScopeId(), r.GetProjectId(), r.GetCanvasId(), r.GetNodeId()}, []*uuid.UUID{&scope, &project, &source.CanvasID, &source.NodeID}) {
		return nil, invalid
	}
	policy := prompt.MatchCanvasRevision
	switch r.GetPurpose() {
	case pb.GetGenerationInputRequest_PURPOSE_RECOVERY:
		if source.CanvasRevision != 0 || source.InputRevision != 0 {
			return nil, invalid
		}
	case pb.GetGenerationInputRequest_PURPOSE_NODE_VERSION:
		if source.CanvasRevision <= 0 || source.InputRevision != 0 {
			return nil, invalid
		}
	case pb.GetGenerationInputRequest_PURPOSE_CONFIRMATION, pb.GetGenerationInputRequest_PURPOSE_QUOTE:
		if !source.Valid() {
			return nil, invalid
		}
		if r.GetPurpose() == pb.GetGenerationInputRequest_PURPOSE_CONFIRMATION {
			policy = prompt.MatchInputRevision
		}
	default:
		return nil, invalid
	}
	input, err := s.store.ReadGenerationInput(ctx, scope, project, source, policy)
	switch {
	case errors.Is(err, prompt.ErrDraftNotFound):
		return nil, status.Error(codes.NotFound, "generation source unavailable")
	case errors.Is(err, domain.ErrInputStale):
		return nil, status.Error(codes.FailedPrecondition, "generation input changed")
	case errors.Is(err, domain.ErrInvalidDraft):
		return nil, invalid
	case err != nil:
		return nil, lifecycleError(err)
	}
	out := &pb.GetGenerationInputResponse{ContentVersion: input.ContentVersion}
	if source.InputRevision > 0 {
		out.DraftJson, err = json.Marshal(input.Draft)
		if err != nil {
			return nil, lifecycleError(err)
		}
		out.SubjectReferencesJson, err = json.Marshal(input.SubjectReferences)
		if err != nil {
			return nil, lifecycleError(err)
		}
	}
	return out, nil
}

// GenerationInputs binds all reads to the authenticated actor's selected scope.
func (c *LifecycleClient) GenerationInputs(scope uuid.UUID) prompt.CanvasInputs {
	return scopedInputs{c, scope}
}

type scopedInputs struct {
	client *LifecycleClient
	scope  uuid.UUID
}

func (s scopedInputs) read(ctx context.Context, project uuid.UUID, source domain.InputSource, purpose pb.GetGenerationInputRequest_Purpose) (prompt.CanvasInput, error) {
	var out prompt.CanvasInput
	reply, err := s.client.Client.GetGenerationInput(ctx, &pb.GetGenerationInputRequest{ScopeId: s.scope.String(), ProjectId: project.String(), CanvasId: source.CanvasID.String(), NodeId: source.NodeID.String(), CanvasRevision: source.CanvasRevision, InputRevision: source.InputRevision, Purpose: purpose})
	switch status.Code(err) {
	case codes.NotFound:
		return out, prompt.ErrDraftNotFound
	case codes.FailedPrecondition:
		return out, domain.ErrInputStale
	case codes.InvalidArgument:
		return out, domain.ErrInvalidDraft
	}
	if err != nil {
		return out, err
	}
	if purpose == pb.GetGenerationInputRequest_PURPOSE_RECOVERY {
		return out, nil
	}
	out.ContentVersion = reply.GetContentVersion()
	if out.ContentVersion < 1 {
		return out, domain.ErrInputStale
	}
	if purpose != pb.GetGenerationInputRequest_PURPOSE_NODE_VERSION && (json.Unmarshal(reply.GetDraftJson(), &out.Draft) != nil || out.Draft.Validate() != nil || json.Unmarshal(reply.GetSubjectReferencesJson(), &out.SubjectReferences) != nil) {
		return prompt.CanvasInput{}, domain.ErrInvalidDraft
	}
	return out, nil
}

func (s scopedInputs) CheckCanvasInputOwner(ctx context.Context, project uuid.UUID, owner domain.InputOwner) error {
	_, err := s.read(ctx, project, domain.InputSource{CanvasID: owner.CanvasID, NodeID: owner.NodeID}, pb.GetGenerationInputRequest_PURPOSE_RECOVERY)
	return err
}
func (s scopedInputs) ReadCanvasInput(ctx context.Context, project uuid.UUID, source domain.InputSource, policy prompt.CanvasRevisionPolicy) (prompt.CanvasInput, error) {
	purpose := pb.GetGenerationInputRequest_PURPOSE_QUOTE
	if policy == prompt.MatchInputRevision {
		purpose = pb.GetGenerationInputRequest_PURPOSE_CONFIRMATION
	}
	return s.read(ctx, project, source, purpose)
}

// NodeVersion reads an ordinary generation target at the quoted revision.
func (c *LifecycleClient) NodeVersion(ctx context.Context, scope, project, canvas, node uuid.UUID, revision int64) (int64, error) {
	out, err := (scopedInputs{c, scope}).read(ctx, project, domain.InputSource{CanvasID: canvas, NodeID: node, CanvasRevision: revision}, pb.GetGenerationInputRequest_PURPOSE_NODE_VERSION)
	return out.ContentVersion, err
}
