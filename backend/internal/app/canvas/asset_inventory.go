package canvas

import (
	"context"
	"encoding/json"

	"gorm.io/gorm"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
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

// GetAssetCreation recovers immutable asset identities including imported ones.
func (s *LifecycleServer) GetAssetCreation(ctx context.Context, r *pb.GetAssetCreationRequest) (*pb.GetAssetCreationResponse, error) {
	if err := authenticateInternalCanvas(ctx, s.token, lifecycleAudience); err != nil {
		return nil, err
	}
	var actor, scope, key uuid.UUID
	if s.mutations == nil || !readUUIDs([]string{r.ActorId, r.ScopeId, r.Key}, []*uuid.UUID{&actor, &scope, &key}) || len(r.RequestHash) != 64 {
		return nil, status.Error(codes.InvalidArgument, "invalid asset creation key")
	}
	var row struct {
		RequestHash  string
		ScopeID      uuid.UUID
		ResponseBody platformdb.JSONB
	}
	result := s.mutations.db.WithContext(ctx).
		Table("canvas.asset_creation_receipt").
		Select("request_hash, scope_id, response_body").
		Where("actor_id = ? AND idem_key = ?", actor, key).
		Scan(&row)
	if result.Error != nil {
		return nil, lifecycleError(result.Error)
	}
	if result.RowsAffected > 0 && (row.ScopeID != scope || row.RequestHash != r.RequestHash) {
		return nil, status.Error(codes.AlreadyExists, "conflicting creation")
	}
	return &pb.GetAssetCreationResponse{ReceiptJson: []byte(row.ResponseBody)}, nil
}

func (c independentCreator) priorCreation(ctx context.Context, actor identity.Principal, seed app.AssetSeed) (app.CreatedAssetCanvas, bool, error) {
	var out app.CreatedAssetCanvas
	result, err := c.client.Client.GetAssetCreation(ctx, &pb.GetAssetCreationRequest{ActorId: actor.ID.String(), ScopeId: actor.ScopeID.String(), Key: seed.Key.String(), RequestHash: seed.RequestHash})
	if status.Code(err) == codes.AlreadyExists {
		return out, false, app.ErrIdempotencyConflict
	}
	if err != nil || len(result.ReceiptJson) == 0 {
		return out, false, err
	}
	if json.Unmarshal(result.ReceiptJson, &out) != nil || out.ID == uuid.Nil || out.ProjectID == uuid.Nil || out.Kind != seed.Kind || out.TemplateKey != seed.TemplateKey {
		return out, false, app.ErrServiceConflict
	}
	var active bool
	err = c.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := AssetCreationAuthority(tx).AuthorizeAssetCreation(ctx, actor); err != nil {
			return err
		}
		var row struct {
			Status          string
			InitialCanvasID uuid.UUID
			IsDelete        bool
		}
		r := tx.Table("workspace.project").
			Select("status, initial_canvas_id, is_delete").
			Where("id = ? AND org_id = ? AND owner_scope_id = ? AND owner_id = ?", out.ProjectID, actor.OrgID, actor.ScopeID, actor.ID).
			Scan(&row)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 || row.IsDelete {
			return app.ErrNotFound
		}
		if row.Status == "provisioning" {
			return nil
		}
		if row.InitialCanvasID != out.ID {
			return app.ErrNotFound
		}
		active = true
		return nil
	})
	if err != nil || !active {
		return out, false, err
	}
	exists, err := c.client.HasDocument(ctx, out.ProjectID, actor.ScopeID, out.ID)
	if err == nil && !exists {
		err = app.ErrNotFound
	}
	return out, exists, err
}
