package aigateway

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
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
	if errors.Is(err, workspace.ErrProjectStateConflict) {
		// A read-only project can be restored. Do not complete its polling task.
		return evidencepg.Policy{}, domain.ErrUnavailable
	}
	if err != nil {
		return evidencepg.Policy{}, domain.ErrForbidden
	}
	policy, err := evidencepg.ReadPolicy(tx, ref.ProjectID)
	if err != nil {
		return evidencepg.Policy{}, err
	}
	if policy.ProjectID != ref.ProjectID || policy.Generation != generation || policy.IndexWriter != evidencepg.WriterAgent ||
		policy.ActorID != ref.ActorID || policy.OrgID != ref.OrgID || policy.ScopeID != access.OwnerScopeID {
		return evidencepg.Policy{}, domain.ErrForbidden
	}
	if policy.ReleaseID == uuid.Nil {
		return evidencepg.Policy{}, domain.ErrUnavailable
	}
	return policy, nil
}
