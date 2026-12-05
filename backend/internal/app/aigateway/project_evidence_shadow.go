package aigateway

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

func shadowLease(req *agentpb.ProjectEvidenceIndexLease) (taskruntime.Job, uuid.UUID, error) {
	generation, err := uuid.Parse(req.GetGeneration())
	owner := req.GetOwner()
	if err != nil || generation == uuid.Nil || strings.TrimSpace(owner) == "" || len(owner) > 128 || req.GetEpoch() <= 0 {
		return taskruntime.Job{}, uuid.Nil, status.Error(codes.InvalidArgument, "invalid Agent evidence index lease")
	}
	return taskruntime.Job{Kind: agentEvidenceIndexTask, BusinessID: generation.String(), Owner: owner, Epoch: req.GetEpoch()}, generation, nil
}

// PrepareProjectEvidenceShadowPage replays exact settled purchases without charging the project again.
func (d *DispatchControlPlane) PrepareProjectEvidenceShadowPage(ctx context.Context, req *agentpb.ProjectEvidenceIndexLease) (*agentpb.ProjectEvidenceShadowPage, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil {
		return nil, status.Error(codes.Unavailable, "project evidence control plane unavailable")
	}
	lease, generation, err := shadowLease(req)
	if err != nil {
		return nil, err
	}
	var out *agentpb.ProjectEvidenceShadowPage
	err = d.runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		p, err := authorizeAgentIndexLease(ctx, tx, lease, generation)
		if err != nil {
			return err
		}
		rows, err := evidencepg.StageShadowPage(tx, p, maxEvidencePageSize)
		if err != nil {
			return err
		}
		out = &agentpb.ProjectEvidenceShadowPage{
			OrgId: p.OrgID.String(), ProjectId: p.ProjectID.String(), Generation: generation.String(),
			ModelReleaseId: p.ReleaseID.String(), Profile: evidencepg.Profile,
		}
		for _, row := range rows {
			vector, err := gatewaypg.ReadSettledEmbeddingVector(tx, p.ActorID, p.ScopeID, p.ProjectID, p.BudgetID, p.ReleaseID, documentEmbeddingKey(p, row.Version))
			if err != nil {
				return err
			}
			out.Vectors = append(out.Vectors, &agentpb.ProjectEvidenceShadowVector{
				VectorId: row.VectorID.String(), Values: vector,
				Reference: &agentpb.ProjectEvidenceReference{Kind: row.Kind, Id: row.ID.String(), Part: int32(row.Part), Version: row.Version},
			})
		}
		return nil
	})
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}
	return out, nil
}

// CommitProjectEvidenceShadowPage confirms only previously staged, still-current writes.
func (d *DispatchControlPlane) CommitProjectEvidenceShadowPage(ctx context.Context, req *agentpb.CommitProjectEvidenceShadowPageRequest) (*agentpb.ProjectEvidenceShadowPageResult, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil {
		return nil, status.Error(codes.Unavailable, "project evidence control plane unavailable")
	}
	lease, generation, err := shadowLease(req.GetLease())
	if err != nil {
		return nil, err
	}
	if len(req.GetVectorIds()) == 0 || len(req.GetVectorIds()) > maxEvidencePageSize {
		return nil, status.Error(codes.InvalidArgument, "invalid shadow receipt size")
	}
	ids := make([]uuid.UUID, 0, len(req.GetVectorIds()))
	seen := make(map[uuid.UUID]bool, len(req.GetVectorIds()))
	for _, raw := range req.GetVectorIds() {
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil || seen[id] {
			return nil, status.Error(codes.InvalidArgument, "invalid or duplicate shadow vector ID")
		}
		seen[id] = true
		ids = append(ids, id)
	}
	err = d.runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		p, err := authorizeAgentIndexLease(ctx, tx, lease, generation)
		if err != nil {
			return err
		}
		err = evidencepg.CommitShadowPage(tx, p, ids)
		if errors.Is(err, evidencepg.ErrStale) {
			return domain.ErrConflict
		}
		return err
	})
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}
	return &agentpb.ProjectEvidenceShadowPageResult{Accepted: int32(len(ids))}, nil
}

type evidenceShadowRunner interface {
	RunProjectEvidenceShadowPage(context.Context, *agentpb.ProjectEvidenceIndexLease) (*agentpb.ProjectEvidenceShadowPageResult, error)
}

// RegisterEvidenceShadowWorker relays one bounded page while taskruntime renews the lease.
func RegisterEvidenceShadowWorker(handlers map[string]taskruntime.Handler, runner evidenceShadowRunner) {
	handlers[agentEvidenceIndexTask] = func(ctx context.Context, job taskruntime.Job) (time.Time, error) {
		pageCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
		defer cancel()
		result, err := runner.RunProjectEvidenceShadowPage(pageCtx, &agentpb.ProjectEvidenceIndexLease{
			Generation: job.BusinessID, Owner: job.Owner, Epoch: job.Epoch,
		})
		if errors.Is(context.Cause(ctx), taskruntime.ErrStopRequested) {
			return time.Time{}, nil
		}
		if err != nil {
			return time.Time{}, err
		}
		if result.GetStopped() || result.GetAccepted() == 0 {
			return time.Time{}, nil
		}
		return time.Now(), nil
	}
}

// ScheduleEvidenceShadow is an explicit offline operation. It never changes the live reader or writer.
func ScheduleEvidenceShadow(ctx context.Context, db *gorm.DB, project, actor uuid.UUID) error {
	if project == uuid.Nil || actor == uuid.Nil {
		return domain.ErrInvalid
	}
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "evidence/"+project.String()).Error; err != nil {
			return err
		}
		org, generation, err := evidencepg.ReadShadowPolicyBinding(tx, project)
		if err != nil {
			return err
		}
		// Follow the worker's task -> account -> project lock order when a
		// related task already exists. Recheck the policy after taking locks.
		if err := tx.Exec("SELECT 1 FROM infra.task_work WHERE service_owner=infra.runtime_owner() AND kind=? AND business_id=? FOR UPDATE", agentEvidenceIndexTask, generation.String()).Error; err != nil {
			return err
		}
		if _, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, identity.Principal{ID: actor, OrgID: org}, project, true); err != nil {
			return domain.ErrForbidden
		}
		p, err := evidencepg.ReadPolicy(tx, project)
		if err != nil {
			return err
		}
		if p.ProjectID != project || p.Generation != generation || p.ActorID != actor || !p.QueryReady() {
			return domain.ErrForbidden
		}
		ref := agentEvidenceIndexReference{ProjectID: project, ReleaseID: p.ReleaseID, ActorID: p.ActorID, OrgID: p.OrgID}
		// Do not replace a live lease. Keep the epoch monotonically increasing
		// when the operator restarts a parked job or selects a new release.
		raw, err := json.Marshal(ref)
		if err != nil {
			return err
		}
		return tx.Exec(`INSERT INTO infra.task_work(kind,business_id,next_run_at,reference)
		  VALUES(?,?,clock_timestamp(),?::jsonb) ON CONFLICT(service_owner,kind,business_id) DO UPDATE
		  SET next_run_at=clock_timestamp(),reference=EXCLUDED.reference,failed_at=NULL,completed_at=NULL,
		      stop_requested_at=NULL,failures=0,owner=NULL,lease_until=NULL
		  WHERE infra.task_work.owner IS NULL OR infra.task_work.lease_until<=clock_timestamp()`,
			agentEvidenceIndexTask, p.Generation.String(), string(raw)).Error
	})
}
