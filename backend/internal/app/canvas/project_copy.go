package canvas

import (
	"context"
	"encoding/json"
	"strings"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
)

// ProjectCopy routes immutable workspace jobs to the Canvas copy owner.
func (s *LifecycleServer) ProjectCopy(ctx context.Context, r *pb.ProjectCopyRequest) (*pb.ProjectCopyResponse, error) {
	if err := authenticateInternalCanvas(ctx, s.token, lifecycleAudience); err != nil {
		return nil, err
	}
	var intent pg.CopyIntent
	if s.mutations == nil || r.Action == 0 || json.Unmarshal(r.IntentJson, &intent) != nil {
		return nil, status.Error(codes.InvalidArgument, "invalid project copy")
	}
	result, err := s.mutations.owner.ExecuteCopy(ctx, strings.ToLower(strings.TrimPrefix(r.Action.String(), "ACTION_")), intent)
	if err != nil {
		return nil, lifecycleError(err)
	}
	data, err := json.Marshal(result)
	return &pb.ProjectCopyResponse{ResultJson: data}, err
}

// CopyCall sends an owner command. Project copy snapshots are bounded at 32 MiB.
func (c *LifecycleClient) CopyCall(ctx context.Context, action string, intent pg.CopyIntent) (pg.CopyData, error) {
	var result pg.CopyData
	data, err := json.Marshal(intent)
	if err != nil {
		return result, err
	}
	reply, err := c.Client.ProjectCopy(ctx, &pb.ProjectCopyRequest{Action: pb.ProjectCopyRequest_Action(pb.ProjectCopyRequest_Action_value["ACTION_"+strings.ToUpper(action)]), IntentJson: data}, grpc.MaxCallRecvMsgSize(36<<20))
	if err != nil {
		return result, err
	}
	err = json.Unmarshal(reply.ResultJson, &result)
	return result, err
}
