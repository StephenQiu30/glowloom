package aigateway

import (
	"context"
	"slices"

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
)

// ValidateProjectEvidenceCandidates returns only current, authorized locators, not source text.
func (d *DispatchControlPlane) ValidateProjectEvidenceCandidates(ctx context.Context, req *agentpb.ValidateProjectEvidenceCandidatesRequest) (*agentpb.ValidateProjectEvidenceCandidatesResponse, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil {
		return nil, status.Error(codes.Unavailable, "project evidence control plane unavailable")
	}
	claims := req.GetIdentity()
	var actor identity.Principal
	var project, generation, release uuid.UUID
	for _, field := range []struct {
		raw string
		id  *uuid.UUID
	}{
		{claims.GetActorId(), &actor.ID}, {claims.GetOrgId(), &actor.OrgID}, {claims.GetScopeId(), &actor.ScopeID},
		{claims.GetProjectId(), &project}, {req.GetGeneration(), &generation}, {req.GetModelReleaseId(), &release},
	} {
		id, err := uuid.Parse(field.raw)
		if err != nil || id == uuid.Nil {
			return nil, status.Error(codes.InvalidArgument, "invalid project candidate scope")
		}
		*field.id = id
	}
	kinds := evidence.EmbeddingKinds()
	if len(req.GetVectorIds()) > 50 || len(req.GetKinds()) > len(kinds) || req.GetProfile() != evidencepg.Profile {
		return nil, status.Error(codes.InvalidArgument, "invalid project candidate filters")
	}
	for _, kind := range req.GetKinds() {
		if !slices.Contains(kinds, kind) {
			return nil, status.Error(codes.InvalidArgument, "invalid project candidate kind")
		}
	}
	ids := make([]uuid.UUID, 0, len(req.GetVectorIds()))
	seen := make(map[uuid.UUID]bool, len(req.GetVectorIds()))
	for _, raw := range req.GetVectorIds() {
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil || seen[id] {
			return nil, status.Error(codes.InvalidArgument, "invalid or duplicate vector ID")
		}
		seen[id] = true
		ids = append(ids, id)
	}
	out := &agentpb.ValidateProjectEvidenceCandidatesResponse{}
	err := d.runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		access, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, actor, project, false)
		if err != nil || access.OwnerScopeID != actor.ScopeID {
			return domain.ErrForbidden
		}
		p, err := evidencepg.ReadPolicy(tx, project)
		if err != nil {
			return err
		}
		if p.OrgID != actor.OrgID || p.ScopeID != actor.ScopeID || p.Generation != generation || !p.QueryReady() || *p.ActiveReleaseID != release {
			return domain.ErrConflict
		}
		rows, err := evidencepg.ValidateAgentCandidates(tx, p, ids, req.GetKinds())
		if err != nil {
			return err
		}
		for _, v := range rows {
			out.Candidates = append(out.Candidates, &agentpb.ProjectEvidenceCandidate{
				VectorId:  v.VectorID.String(),
				Reference: &agentpb.ProjectEvidenceReference{Kind: v.Kind, Id: v.ID.String(), Part: int32(v.Part), Version: v.Version},
			})
		}
		return nil
	})
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}
	return out, nil
}
