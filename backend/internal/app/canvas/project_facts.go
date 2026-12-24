package canvas

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
)

// ReadProjectFact resolves an authorized Backend project's memory, goal or quote binding.
func (s *LifecycleServer) ReadProjectFact(ctx context.Context, r *pb.ReadProjectFactRequest) (*pb.ReadProjectFactResponse, error) {
	if err := authenticateInternalCanvas(ctx, s.token, lifecycleAudience); err != nil {
		return nil, err
	}
	project, err := uuid.Parse(r.ProjectId)
	invalid := status.Error(codes.InvalidArgument, "invalid project fact")
	if err != nil || project == uuid.Nil || s.mutations == nil {
		return nil, invalid
	}
	out := &pb.ReadProjectFactResponse{}
	err = s.mutations.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var registered int64
		if err := tx.Table("canvas.project_registration").
			Where("project_id = ? AND state = ?", project, "created").
			Limit(1).
			Count(&registered).Error; err != nil {
			return err
		}
		if registered == 0 {
			return app.ErrNotFound
		}
		var key app.QuoteSourceKey
		switch fact := r.Fact.(type) {
		case *pb.ReadProjectFactRequest_RoleNodeId:
			node, err := uuid.Parse(fact.RoleNodeId)
			if err != nil || node == uuid.Nil {
				return graph.ErrInvalidCommand
			}
			ids, err := s.mutations.owner.RoleDocuments(ctx, project, node)
			if err != nil {
				return err
			}
			out.SubjectJson, err = json.Marshal(ids)
			return err
		case *pb.ReadProjectFactRequest_SubjectKeyJson:
			if json.Unmarshal(fact.SubjectKeyJson, &key) != nil || key.Revision < 1 || key.NodeID == uuid.Nil {
				return graph.ErrInvalidCommand
			}
			node, err := pg.ReadSubjectInput(ctx, tx, project, key.NodeID, key.Revision)
			if err != nil {
				return err
			}
			out.SubjectJson, err = json.Marshal(node)
			return err
		case *pb.ReadProjectFactRequest_ShotId:
			shot, err := uuid.Parse(fact.ShotId)
			if err != nil || shot == uuid.Nil {
				return graph.ErrInvalidCommand
			}
			var present int64
			if err := tx.Table("canvas.node AS n").
				Joins("JOIN canvas.document AS d ON d.id = n.document_id AND NOT d.is_delete").
				Where("d.project_id = ? AND NOT n.is_delete AND n.node_type = ? AND n.config#>'{storyboard,shots}' @> jsonb_build_array(jsonb_build_object('id', ?::text))", project, "storyboard", shot.String()).
				Limit(1).
				Count(&present).Error; err != nil {
				return err
			}
			out.Present = present > 0
			return nil
		case *pb.ReadProjectFactRequest_GoalKeyJson:
			if json.Unmarshal(fact.GoalKeyJson, &key) != nil || key.Revision < 1 {
				return graph.ErrInvalidCommand
			}
			var err error
			out.Present, err = pg.LiveGoalNode(ctx, tx, project, key.CanvasID, key.NodeID, key.Revision)
			return err
		case *pb.ReadProjectFactRequest_QuoteKeyJson:
			if json.Unmarshal(fact.QuoteKeyJson, &key) != nil || key.ShotID == nil || key.ShotRevision == nil {
				return graph.ErrInvalidCommand
			}
			src, err := pg.ReadQuoteSource(tx, project, key, r.ExactRevision)
			if err != nil {
				return err
			}
			out.ShotJson, err = json.Marshal(src.Shot)
			return err
		default:
			return graph.ErrInvalidCommand
		}
	})
	var conflict *app.RevisionConflict
	switch {
	case errors.As(err, &conflict), errors.Is(err, graph.ErrStoryboardConflict):
		return nil, status.Error(codes.Aborted, "stale storyboard")
	case errors.Is(err, graph.ErrInvalidCommand):
		return nil, invalid
	case errors.Is(err, app.ErrNotFound):
		return nil, status.Error(codes.NotFound, "missing source")
	case err != nil:
		return nil, lifecycleError(err)
	}
	return out, nil
}

// ShotExists validates a scoped project-memory target.
func (c *LifecycleClient) ShotExists(ctx context.Context, project, shot uuid.UUID) (bool, error) {
	r, err := c.Client.ReadProjectFact(ctx, &pb.ReadProjectFactRequest{ProjectId: project.String(), Fact: &pb.ReadProjectFactRequest_ShotId{ShotId: shot.String()}})
	if status.Code(err) == codes.NotFound {
		return false, nil
	}
	return r.GetPresent(), err
}

// LiveGoalNode requires an existing node at or beyond the goal revision.
func (c *LifecycleClient) LiveGoalNode(ctx context.Context, project, doc, node uuid.UUID, revision int64) (bool, error) {
	raw, err := json.Marshal(app.QuoteSourceKey{CanvasID: doc, NodeID: node, Revision: revision})
	if err != nil {
		return false, err
	}
	r, err := c.Client.ReadProjectFact(ctx, &pb.ReadProjectFactRequest{ProjectId: project.String(), Fact: &pb.ReadProjectFactRequest_GoalKeyJson{GoalKeyJson: raw}})
	if status.Code(err) == codes.NotFound {
		return false, nil
	}
	return r.GetPresent(), err
}

// ReadShotSource keeps quote and confirmation revision rules on the same owner.
func (c *LifecycleClient) ReadShotSource(ctx context.Context, project uuid.UUID, key app.QuoteSourceKey, exact bool) (app.QuoteSource, error) {
	var src app.QuoteSource
	raw, err := json.Marshal(key)
	if err != nil {
		return src, err
	}
	r, err := c.Client.ReadProjectFact(ctx, &pb.ReadProjectFactRequest{ProjectId: project.String(), ExactRevision: exact, Fact: &pb.ReadProjectFactRequest_QuoteKeyJson{QuoteKeyJson: raw}})
	switch status.Code(err) {
	case codes.Aborted:
		return src, graph.ErrStoryboardConflict
	case codes.NotFound:
		return src, app.ErrNotFound
	case codes.InvalidArgument:
		return src, graph.ErrInvalidCommand
	case codes.OK:
		if json.Unmarshal(r.ShotJson, &src.Shot) != nil || src.Shot == nil {
			return src, app.ErrServiceConflict
		}
		return src, nil
	default:
		return src, err
	}
}

// SubjectInput resolves an immutable local subject revision after project authorization.
func (c *LifecycleClient) SubjectInput(ctx context.Context, project, node uuid.UUID, revision int64) (graph.Node, error) {
	var result graph.Node
	raw, err := json.Marshal(app.QuoteSourceKey{NodeID: node, Revision: revision})
	if err != nil {
		return result, err
	}
	reply, err := c.Client.ReadProjectFact(ctx, &pb.ReadProjectFactRequest{ProjectId: project.String(), Fact: &pb.ReadProjectFactRequest_SubjectKeyJson{SubjectKeyJson: raw}})
	if err != nil {
		return result, err
	}
	if json.Unmarshal(reply.SubjectJson, &result) != nil || result.Config.Subject == nil || result.Config.Subject.Local == nil {
		return result, app.ErrServiceConflict
	}
	return result, nil
}

// RoleDocuments finds the owning documents for a project role.
func (c *LifecycleClient) RoleDocuments(ctx context.Context, project, node uuid.UUID) ([]uuid.UUID, error) {
	reply, err := c.Client.ReadProjectFact(ctx, &pb.ReadProjectFactRequest{ProjectId: project.String(), Fact: &pb.ReadProjectFactRequest_RoleNodeId{RoleNodeId: node.String()}})
	if err != nil {
		return nil, err
	}
	var ids []uuid.UUID
	err = json.Unmarshal(reply.SubjectJson, &ids)
	return ids, err
}
