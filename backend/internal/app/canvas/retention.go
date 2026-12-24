package canvas

import (
	"context"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
)

type expiredProjects struct {
	client *LifecycleClient
	tx     *gorm.DB
}

// ExpiredProjects binds the request to the locked workspace retention job.
func (c *LifecycleClient) ExpiredProjects(tx *gorm.DB) interface {
	ClearProjectContent(context.Context, uuid.UUID) error
} {
	return expiredProjects{c, tx}
}

func (e expiredProjects) ClearProjectContent(ctx context.Context, id uuid.UUID) error {
	var row struct {
		OrgID, OwnerScopeID, InitialCanvasID uuid.UUID
		Revision                             int64
		PurgeAfter                           time.Time
	}
	r := e.tx.WithContext(ctx).
		Table("workspace.project AS p").
		Select("p.org_id, p.owner_scope_id, p.initial_canvas_id, p.revision, p.purge_after").
		Joins("JOIN workspace.project_retention_job AS j ON j.project_id = p.id AND j.org_id = p.org_id AND j.owner_scope_id = p.owner_scope_id AND j.deleted_revision = p.revision AND j.purge_after = p.purge_after").
		Where("p.id = ? AND p.is_delete AND j.status = ? AND p.purge_after <= clock_timestamp() AND p.purge_after > p.delete_time", id, "pending").
		Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "p, j", Raw: true}}).
		Scan(&row)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 || row.InitialCanvasID == uuid.Nil {
		return app.ErrServiceConflict
	}
	reply, err := e.client.Client.ClearExpiredProject(ctx, &pb.ClearExpiredProjectRequest{ProjectId: id.String(), OrgId: row.OrgID.String(), ScopeId: row.OwnerScopeID.String(), CanvasId: row.InitialCanvasID.String(), DeletedRevision: row.Revision, PurgeAfterUnixMicros: row.PurgeAfter.UnixMicro()})
	if err != nil {
		return err
	}
	if reply.ProjectId != id.String() || reply.DeletedRevision != row.Revision {
		return app.ErrServiceConflict
	}
	return nil
}

// ClearExpiredProject only accepts the registered project identity after expiry.
func (s *LifecycleServer) ClearExpiredProject(ctx context.Context, r *pb.ClearExpiredProjectRequest) (*pb.ClearExpiredProjectResponse, error) {
	if err := authenticateInternalCanvas(ctx, s.token, lifecycleAudience); err != nil {
		return nil, err
	}
	var project, org, scope, main uuid.UUID
	if s.mutations == nil || !readUUIDs([]string{r.ProjectId, r.OrgId, r.ScopeId, r.CanvasId}, []*uuid.UUID{&project, &org, &scope, &main}) || r.DeletedRevision <= 0 || r.PurgeAfterUnixMicros <= 0 || time.UnixMicro(r.PurgeAfterUnixMicros).After(time.Now()) {
		return nil, status.Error(codes.InvalidArgument, "invalid expired project")
	}
	if err := s.mutations.owner.ClearExpiredProject(ctx, project, org, scope, main); err != nil {
		return nil, lifecycleError(err)
	}
	return &pb.ClearExpiredProjectResponse{ProjectId: project.String(), DeletedRevision: r.DeletedRevision}, nil
}
