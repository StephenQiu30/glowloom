package canvas

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ListAssetCanvases accepts only Backend-authorized batches for one scope.
func (s *LifecycleServer) ListAssetCanvases(ctx context.Context, r *pb.ListAssetCanvasesRequest) (*pb.ListAssetCanvasesResponse, error) {
	if err := authenticateInternalCanvas(ctx, s.token, lifecycleAudience); err != nil {
		return nil, err
	}
	var actor identity.Principal
	var filter app.AssetListInput
	var projects []app.AssetProjectView
	if !readUUIDs([]string{r.GetActorId(), r.GetScopeId(), r.GetOrgId()}, []*uuid.UUID{&actor.ID, &actor.ScopeID, &actor.OrgID}) || json.Unmarshal(r.GetFiltersJson(), &filter) != nil || json.Unmarshal(r.GetProjectsJson(), &projects) != nil || len(projects) == 0 || len(projects) > 256 {
		return nil, status.Error(codes.InvalidArgument, "invalid asset query")
	}
	rows, err := s.store.ReadAssetBatch(ctx, actor, filter, projects)
	if err != nil {
		return nil, lifecycleError(err)
	}
	data, err := json.Marshal(rows)
	if err != nil {
		return nil, lifecycleError(err)
	}
	return &pb.ListAssetCanvasesResponse{ItemsJson: data}, nil
}

// ReadAssetBatch validates that each result belongs to the requested project set.
func (c *LifecycleClient) ReadAssetBatch(ctx context.Context, actor identity.Principal, input app.AssetListInput, projects []app.AssetProjectView) ([]app.AssetCanvas, error) {
	filters, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(projects)
	if err != nil {
		return nil, err
	}
	out, err := c.Client.ListAssetCanvases(ctx, &pb.ListAssetCanvasesRequest{ActorId: actor.ID.String(), ScopeId: actor.ScopeID.String(), OrgId: actor.OrgID.String(), FiltersJson: filters, ProjectsJson: data})
	if err != nil {
		return nil, err
	}
	var rows []app.AssetCanvas
	if json.Unmarshal(out.GetItemsJson(), &rows) != nil || len(rows) > input.Limit+1 {
		return nil, app.ErrServiceConflict
	}
	allowed := make(map[uuid.UUID]uuid.UUID, len(projects))
	for _, p := range projects {
		allowed[p.ID] = p.InitialCanvasID
	}
	for _, row := range rows {
		main, ok := allowed[row.ProjectID]
		if !ok || row.ID == uuid.Nil || row.IsMain != (main == row.ID) || row.Kind != input.Kind || row.Collection != input.Collection {
			return nil, app.ErrServiceConflict
		}
	}
	return rows, nil
}
