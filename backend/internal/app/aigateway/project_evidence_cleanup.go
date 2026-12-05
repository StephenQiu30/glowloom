package aigateway

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

const (
	agentVectorCleanupTask = "project.evidence_agent_vector_cleanup"
	agentVectorCleanupPage = 32
)

type evidenceVectorCleaner interface {
	CleanupProjectEvidenceVectors(context.Context, *agentpb.CleanupProjectEvidenceVectorsRequest) error
}

// RegisterEvidenceCleanupWorker owns one durable inspection/deletion sweep. In
// contrast to indexing, it never needs live project membership or a model key.
func RegisterEvidenceCleanupWorker(ctx context.Context, db *gorm.DB, handlers map[string]taskruntime.Handler, cleaner evidenceVectorCleaner) error {
	if err := taskruntime.Enqueue(ctx, db, agentVectorCleanupTask, "periodic", time.Now()); err != nil {
		return err
	}
	handlers[agentVectorCleanupTask] = func(ctx context.Context, job taskruntime.Job) (time.Time, error) {
		var req *agentpb.CleanupProjectEvidenceVectorsRequest
		var checked int64
		var cleanupIDs []uuid.UUID
		err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			if err := taskruntime.Fence(ctx, tx, job); err != nil {
				return err
			}
			var err error
			checked, err = evidencepg.RecheckAgentVectors(tx, agentVectorCleanupPage)
			if err != nil {
				return err
			}
			scope, ids, err := evidencepg.DueAgentVectorCleanup(tx, agentVectorCleanupPage)
			if err != nil || len(ids) == 0 {
				return err
			}
			cleanupIDs = ids
			req = &agentpb.CleanupProjectEvidenceVectorsRequest{Scope: &agentpb.ProjectEvidenceVectorScope{
				OrgId: scope.OrgID.String(), ProjectId: scope.ProjectID.String(), Generation: scope.Generation.String(),
				ModelReleaseId: scope.ReleaseID.String(), Profile: scope.Profile,
			}}
			for _, id := range ids {
				req.VectorIds = append(req.VectorIds, id.String())
			}
			return nil
		})
		if err != nil {
			return time.Time{}, err
		}
		if req == nil && checked < agentVectorCleanupPage {
			return time.Now().Add(time.Minute), nil
		}
		if req != nil {
			deleteCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
			err := cleaner.CleanupProjectEvidenceVectors(deleteCtx, req)
			cancel()
			if ctx.Err() != nil {
				return time.Time{}, ctx.Err()
			}
			delay := 24 * time.Hour
			if err != nil {
				// An outage should not park the only cleanup sweep or starve
				// other scopes. Persist the group's retry without confirming it.
				delay = 5 * time.Minute
			}
			if saveErr := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
				if err := taskruntime.Fence(ctx, tx, job); err != nil {
					return err
				}
				return evidencepg.RecordAgentVectorCleanup(tx, cleanupIDs, time.Now().Add(delay), err == nil)
			}); saveErr != nil {
				return time.Time{}, saveErr
			}
		}
		return time.Now(), nil
	}
	return nil
}
