package aigateway

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

const (
	agentEvidenceIndexTask = "project.evidence_agent_index"
	maxEvidencePageSize    = 16
	maxEvidencePageBytes   = 1 << 20
)

type agentEvidenceIndexReference struct {
	ProjectID uuid.UUID `json:"project_id"`
	ReleaseID uuid.UUID `json:"model_release_id"`
	ActorID   uuid.UUID `json:"actor_id"`
	OrgID     uuid.UUID `json:"org_id"`
}

// ReadProjectEvidenceIndexBatch serves the current source versions for one
// authorized Agent-index lease. It does not stage or activate vector writes.
func (d *DispatchControlPlane) ReadProjectEvidenceIndexBatch(ctx context.Context, req *agentpb.ReadProjectEvidenceIndexBatchRequest) (*agentpb.ReadProjectEvidenceIndexBatchResponse, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil {
		return nil, status.Error(codes.Unavailable, "project evidence control plane unavailable")
	}
	generation, err := uuid.Parse(req.GetGeneration())
	owner, size := req.GetOwner(), int(req.GetPageSize())
	if err != nil || generation == uuid.Nil || strings.TrimSpace(owner) == "" || len(owner) > 128 || req.GetEpoch() < 1 || size < 0 || size > maxEvidencePageSize {
		return nil, status.Error(codes.InvalidArgument, "invalid Agent evidence index lease or page size")
	}
	if size == 0 {
		size = maxEvidencePageSize
	}
	var after evidence.Reference
	if cursor := req.GetAfter(); cursor != nil {
		id, err := uuid.Parse(cursor.GetId())
		if err != nil || id == uuid.Nil || cursor.GetPart() < 1 || cursor.GetPart() > 10000 || !slices.Contains(evidence.EmbeddingKinds(), cursor.GetKind()) {
			return nil, status.Error(codes.InvalidArgument, "invalid project evidence cursor")
		}
		after = evidence.Reference{Kind: cursor.GetKind(), ID: id, Part: int(cursor.GetPart())}
	}
	lease := taskruntime.Job{Kind: agentEvidenceIndexTask, BusinessID: generation.String(), Owner: owner, Epoch: req.GetEpoch()}
	var out *agentpb.ReadProjectEvidenceIndexBatchResponse
	err = d.runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		policy, err := authorizeAgentIndexLease(ctx, tx, lease, generation)
		if err != nil {
			return err
		}
		var modelKey string
		if err := tx.Raw("SELECT name FROM ai.available_model WHERE id=? AND capability=?", policy.ReleaseID, domain.EmbeddingCapability).Row().Scan(&modelKey); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return domain.ErrUnavailable
			}
			return err
		}
		rows, err := evidencepg.ListEmbeddingPassages(tx, policy.ProjectID, after, size+1)
		if err != nil {
			return err
		}
		out = &agentpb.ReadProjectEvidenceIndexBatchResponse{
			Identity: &agentpb.Identity{
				ActorId: policy.ActorID.String(), OrgId: policy.OrgID.String(),
				ScopeId: policy.ScopeID.String(), ProjectId: policy.ProjectID.String(),
			},
			Generation: generation.String(), ModelReleaseId: policy.ReleaseID.String(), Profile: evidencepg.Profile, ModelKey: modelKey,
		}
		var remaining = maxEvidencePageBytes
		for _, row := range rows[:min(size, len(rows))] {
			if len(row.Text) > remaining {
				if len(out.Passages) == 0 {
					return status.Error(codes.ResourceExhausted, "project evidence passage exceeds the page byte limit")
				}
				break
			}
			remaining -= len(row.Text)
			out.Passages = append(out.Passages, &agentpb.ProjectEvidenceIndexPassage{
				Reference: &agentpb.ProjectEvidenceReference{Kind: row.Kind, Id: row.ID.String(), Part: int32(row.Part), Version: row.Version},
				Text:      row.Text,
			})
		}
		if count := len(out.Passages); count > 0 && count < len(rows) {
			last := rows[count-1]
			out.NextAfter = &agentpb.ProjectEvidenceBatchCursor{Kind: last.Kind, Id: last.ID.String(), Part: int32(last.Part)}
		}
		return nil
	})
	if err != nil {
		if status.Code(err) != codes.Unknown {
			return nil, err
		}
		return nil, mapGatewayGRPCError(err)
	}
	return out, nil
}

func authorizeAgentIndexLease(ctx context.Context, tx *gorm.DB, lease taskruntime.Job, generation uuid.UUID) (evidencepg.Policy, error) {
	raw, err := taskruntime.FenceReference(ctx, tx, lease)
	if errors.Is(err, taskruntime.ErrLeaseLost) || errors.Is(err, taskruntime.ErrStopRequested) {
		return evidencepg.Policy{}, domain.ErrForbidden
	}
	if err != nil {
		return evidencepg.Policy{}, err
	}
	var ref agentEvidenceIndexReference
	if json.Unmarshal(raw, &ref) != nil || ref.ProjectID == uuid.Nil || ref.ReleaseID == uuid.Nil || ref.ActorID == uuid.Nil || ref.OrgID == uuid.Nil {
		return evidencepg.Policy{}, domain.ErrForbidden
	}
	actor := identity.Principal{ID: ref.ActorID, OrgID: ref.OrgID}
	// Acquire the account and project locks in the access adapter's order,
	// then check the policy under those locks; never upgrade a shared lock.
	access, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, actor, ref.ProjectID, true)
	if err != nil {
		return evidencepg.Policy{}, domain.ErrForbidden
	}
	policy, err := evidencepg.ReadPolicy(tx, ref.ProjectID)
	if err != nil {
		return evidencepg.Policy{}, err
	}
	if policy.ProjectID != ref.ProjectID || policy.Generation != generation || policy.ReleaseID != ref.ReleaseID ||
		policy.ActorID != ref.ActorID || policy.OrgID != ref.OrgID || policy.ScopeID != access.OwnerScopeID {
		return evidencepg.Policy{}, domain.ErrForbidden
	}
	return policy, nil
}
