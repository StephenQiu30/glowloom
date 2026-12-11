package aigateway

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"

	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

func indexLease(req *agentpb.ProjectEvidenceIndexLease) (taskruntime.Job, uuid.UUID, error) {
	generation, err := uuid.Parse(req.GetGeneration())
	owner := req.GetOwner()
	if err != nil || generation == uuid.Nil || strings.TrimSpace(owner) == "" || len(owner) > 128 || req.GetEpoch() <= 0 {
		return taskruntime.Job{}, uuid.Nil, status.Error(codes.InvalidArgument, "invalid Agent evidence index lease")
	}
	return taskruntime.Job{Kind: evidencepg.AgentIndexTask, BusinessID: generation.String(), Owner: owner, Epoch: req.GetEpoch()}, generation, nil
}

// PrepareProjectEvidenceIndexPage replays exact settled purchases without charging the project again.
func (d *DispatchControlPlane) PrepareProjectEvidenceIndexPage(ctx context.Context, req *agentpb.ProjectEvidenceIndexLease) (*agentpb.ProjectEvidenceIndexPage, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil {
		return nil, status.Error(codes.Unavailable, "project evidence control plane unavailable")
	}
	lease, generation, err := indexLease(req)
	if err != nil {
		return nil, err
	}
	var out *agentpb.ProjectEvidenceIndexPage
	err = d.runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		p, err := authorizeAgentIndexLease(ctx, tx, lease, generation)
		if err != nil {
			return err
		}
		out = &agentpb.ProjectEvidenceIndexPage{
			OrgId: p.OrgID.String(), ProjectId: p.ProjectID.String(), Generation: generation.String(),
			ModelReleaseId: p.ReleaseID.String(), Profile: evidencepg.Profile,
		}
		return prepareIndexPage(ctx, tx, p, lease.Epoch, out)
	})
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}
	return out, nil
}

// prepareIndexPage gives Temporal one bounded batch of passages from the current
// corpus. Only settled receipts may bypass a fresh call through Agent Gateway.
func prepareIndexPage(ctx context.Context, tx *gorm.DB, p evidencepg.Policy, epoch int64, out *agentpb.ProjectEvidenceIndexPage) error {
	keepPolling := true
	out.KeepPolling = &keepPolling
	pending, err := evidencepg.PendingScriptIndex(tx, p.ProjectID)
	if err != nil {
		return err
	}
	if pending != uuid.Nil {
		if err := evidencepg.ScheduleScriptIndex(ctx, tx, evidencepg.ScriptIndexRequest{
			ActorID: p.ActorID, OrgID: p.OrgID, ProjectID: p.ProjectID, VersionID: pending,
		}, time.Now()); err != nil {
			return err
		}
	}
	rows, err := evidencepg.PrepareAgentPassages(tx, p, epoch, maxEvidencePageSize)
	if err != nil {
		return err
	}
	if len(rows) == 0 {
		if pending == uuid.Nil && !p.QueryReady() {
			return evidencepg.ActivatePolicyIndex(tx, p)
		}
		return nil
	}
	var modelKey string
	liveBytes := 0
	for _, row := range rows {
		vector, err := gatewaypg.ReadSettledEmbeddingVector(tx, p.ActorID, p.ScopeID, p.ProjectID, p.BudgetID, p.ReleaseID, documentEmbeddingKey(p, row.Version))
		if err != nil && !errors.Is(err, domain.ErrUnavailable) {
			return err
		}
		item := &agentpb.ProjectEvidenceIndexVector{
			VectorId: row.VectorID.String(),
			Values:   vector,
			Reference: &agentpb.ProjectEvidenceReference{
				Kind:    row.Kind,
				Id:      row.ID.String(),
				Part:    int32(row.Part),
				Version: row.Version,
			},
		}
		if errors.Is(err, domain.ErrUnavailable) {
			if len(row.Text) > maxEvidencePageBytes {
				return domain.ErrInvalid
			}
			if liveBytes > 0 && liveBytes+len(row.Text) > maxEvidencePageBytes {
				break
			}
			liveBytes += len(row.Text)
			if modelKey == "" {
				if err := tx.Raw("SELECT name FROM ai.available_model WHERE id=? AND capability=?", p.ReleaseID, domain.EmbeddingCapability).Row().Scan(&modelKey); err != nil {
					return err
				}
				out.ModelKey = &modelKey
				out.Identity = &agentpb.Identity{
					ActorId:   p.ActorID.String(),
					OrgId:     p.OrgID.String(),
					ScopeId:   p.ScopeID.String(),
					ProjectId: p.ProjectID.String(),
				}
			}
			text := row.Text
			item.TextToEmbed = &text
		}
		out.Vectors = append(out.Vectors, item)
	}
	return nil
}

// CommitProjectEvidenceIndexPage confirms only previously staged, still-current writes.
func (d *DispatchControlPlane) CommitProjectEvidenceIndexPage(ctx context.Context, req *agentpb.CommitProjectEvidenceIndexPageRequest) (*agentpb.ProjectEvidenceIndexPageResult, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil {
		return nil, status.Error(codes.Unavailable, "project evidence control plane unavailable")
	}
	lease, generation, err := indexLease(req.GetLease())
	if err != nil {
		return nil, err
	}
	if len(req.GetVectorIds()) == 0 || len(req.GetVectorIds()) > maxEvidencePageSize {
		return nil, status.Error(codes.InvalidArgument, "invalid index receipt size")
	}
	ids := make([]uuid.UUID, 0, len(req.GetVectorIds()))
	seen := make(map[uuid.UUID]bool, len(req.GetVectorIds()))
	for _, raw := range req.GetVectorIds() {
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil || seen[id] {
			return nil, status.Error(codes.InvalidArgument, "invalid or duplicate index vector ID")
		}
		seen[id] = true
		ids = append(ids, id)
	}
	err = d.runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		p, err := authorizeAgentIndexLease(ctx, tx, lease, generation)
		if err != nil {
			return err
		}
		err = evidencepg.CommitAgentPage(tx, p, ids, lease.Epoch)
		if errors.Is(err, evidencepg.ErrStale) {
			return domain.ErrConflict
		}
		return err
	})
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}
	return &agentpb.ProjectEvidenceIndexPageResult{Accepted: int32(len(ids))}, nil
}

type evidenceIndexRunner interface {
	RunProjectEvidenceIndexPage(context.Context, *agentpb.ProjectEvidenceIndexLease) (*agentpb.ProjectEvidenceIndexPageResult, error)
}

// RegisterEvidenceIndexWorker relays one bounded page while taskruntime renews the lease.
func RegisterEvidenceIndexWorker(handlers map[string]taskruntime.Handler, runner evidenceIndexRunner) {
	handlers[evidencepg.AgentIndexTask] = func(ctx context.Context, job taskruntime.Job) (time.Time, error) {
		pageCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
		defer cancel()
		result, err := runner.RunProjectEvidenceIndexPage(pageCtx, &agentpb.ProjectEvidenceIndexLease{
			Generation: job.BusinessID, Owner: job.Owner, Epoch: job.Epoch,
		})
		if errors.Is(context.Cause(ctx), taskruntime.ErrStopRequested) {
			return time.Time{}, nil
		}
		if err != nil {
			if ctx.Err() != nil {
				return time.Time{}, ctx.Err()
			}
			return time.Now().Add(time.Minute), nil
		}
		if result.GetStopped() {
			return time.Time{}, nil
		}
		if result.GetAccepted() > 0 {
			return time.Now(), nil
		}
		if result.GetKeepPolling() {
			return time.Now().Add(time.Minute), nil
		}
		return time.Time{}, nil
	}
}

func documentEmbeddingKey(p evidencepg.Policy, version string) string {
	return "rag/doc/" + domain.Digest([]byte(p.BudgetID.String()+p.ActorID.String()+p.ReleaseID.String()+evidencepg.Profile+version))
}
