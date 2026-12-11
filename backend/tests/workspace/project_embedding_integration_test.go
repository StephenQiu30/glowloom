package workspace_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"

	agent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	ep "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	gp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	gd "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

type arkKeys struct{}

func (arkKeys) Open(string, uuid.UUID, uuid.UUID, []byte) ([]byte, error) {
	return []byte(`{"api_key":"fixture"}`), nil
}

type evidenceCleaner func(context.Context, *agentpb.CleanupProjectEvidenceVectorsRequest) error

func (clean evidenceCleaner) CleanupProjectEvidenceVectors(ctx context.Context, req *agentpb.CleanupProjectEvidenceVectorsRequest) error {
	return clean(ctx, req)
}

func TestProjectRAGIndexesSearchesAndFencesOriginalReceipts(t *testing.T) {
	// This scenario spans multiple independent worker sweeps, model changes and rebuilds.
	const scenarioTimeout = 3 * time.Minute
	ctx, db := workspaceMigrationDBWithin(t, scenarioTimeout)
	actor, project := lifecycleActorProject(ctx, t, db)
	_, other := lifecycleActorProject(ctx, t, db)
	var target uuid.UUID
	for _, id := range []uuid.UUID{project, other} {
		canvas, node := uuid.New(), uuid.New()
		if id == project {
			target = node
		}
		lifecycleFixtureSQL(t, db, "INSERT INTO canvas.document(id,project_id,name) VALUES(?,?,'创作')", canvas, id)
		lifecycleFixtureSQL(t, db, `INSERT INTO canvas.node(id,document_id,node_type,title,x,y,config) VALUES(?,?,'text','晨渡',0,0,'{"text":"轮船穿过浓雾，码头渐显"}')`, node, canvas)
	}
	admin := gp.New(db, actor, func(context.Context, *gorm.DB, identity.Principal, uuid.UUID, uuid.UUID, bool) error { return nil })
	price := gd.Price{Input: 1000, Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1"}
	model := gd.Model{ID: uuid.New(), Name: "rag-fixture-" + project.String(), Protocol: gd.EmbeddingProtocol, Capability: "text.embed", MaxInput: 16384, MaxOutput: 1, Price: price, PurchaseCap: 10000}
	route := gd.Route{ID: uuid.New(), Group: project.String(), ModelID: model.ID, Supplier: uuid.New(), Credential: uuid.New(), Protocol: model.Protocol, BaseURL: gd.EmbeddingBaseURL, UpstreamModel: gd.EmbeddingModel, Purchase: price}
	require.NoError(t, admin.PublishModel(ctx, model))
	models := aigateway.Catalog{DB: db}
	list := func(capability string) []catalog.ModelCatalogItem {
		t.Helper()
		page, err := models.ListModelsForProject(ctx, actor, catalog.ListModelsInput{ProjectID: project, ModelKey: model.Name, Capability: capability})
		require.NoError(t, err)
		return page.Models
	}
	defaults := workspaceapp.NewModelDefaultsService(aigateway.Defaults{Runtime: &aigateway.Runtime{DB: db}}, time.Now)
	selectDefault := func(name string) error {
		current, err := defaults.Read(ctx, actor, project)
		require.NoError(t, err)
		if name == "" {
			delete(current.DefaultModels, "text.embed")
		} else {
			current.DefaultModels["text.embed"] = name
		}
		_, err = defaults.Save(ctx, actor, workspaceapp.ModelDefaultsChange{ProjectID: project, ExpectedRevision: current.Revision, DefaultModels: current.DefaultModels, IdempotencyKey: uuid.New(), RequestID: uuid.NewString()})
		return err
	}
	require.Empty(t, list("text.embed"))
	require.ErrorIs(t, selectDefault(model.Name), workspaceapp.ErrDefaultModelUnavailable)
	require.NoError(t, admin.PublishRoute(ctx, route, []byte("fixture"), "fixture", 8, 300))
	available := list("text.embed")
	require.Len(t, available, 1)
	require.Equal(t, "text.embed", available[0].Capability)
	require.Equal(t, model.ID, available[0].ReleaseID)
	require.True(t, available[0].Available)
	require.Equal(t, route.ID, available[0].ConfigVersionID)
	require.Equal(t, route.Credential, available[0].CredentialID)
	require.Empty(t, available[0].CurrentVersion.Modes)
	require.JSONEq(t, "[]", string(available[0].CurrentVersion.ParamSchema))
	require.Empty(t, list("text.generate"))
	require.ErrorIs(t, aigateway.ConfigureEvidence(ctx, db, project, actor.ID, 12, true), gd.ErrUnavailable)
	require.NoError(t, selectDefault(available[0].Key))
	require.NoError(t, admin.Grant(ctx, actor.ScopeID, project.String(), 100))
	runtime := &aigateway.Runtime{DB: db, Keys: arkKeys{}}
	require.NoError(t, aigateway.ConfigureEvidence(ctx, db, project, actor.ID, 12, true))
	policy, err := ep.ReadPolicy(db, project)
	require.NoError(t, err)
	require.Equal(t, ep.WriterAgent, policy.IndexWriter)
	require.Equal(t, model.ID, policy.ReleaseID)
	projectDispatch := runtime.DispatchControlPlane()
	actorIdentity := &agentpb.Identity{ActorId: actor.ID.String(), ScopeId: actor.ScopeID.String(), OrgId: actor.OrgID.String(), ProjectId: project.String()}
	contextReq := &agentpb.ProjectEvidenceIndexContextRequest{Identity: actorIdentity}
	const kind = "project.evidence_agent_index"
	leaseStore := taskruntime.NewStore(db).ForBusiness(policy.Generation.String())
	claim, err := leaseStore.Claim(ctx, []string{kind}, "project-index-fixture", time.Minute)
	require.NoError(t, err)
	require.NotNil(t, claim)
	lease := &agentpb.ProjectEvidenceIndexLease{Generation: policy.Generation.String(), Owner: claim.Owner, Epoch: claim.Epoch}
	var ids []string
	var passage ep.Passage
	metadata, err := projectDispatch.GetProjectEvidenceIndexContext(ctx, contextReq)
	require.NoError(t, err)
	require.False(t, metadata.GetAgentIndexReady())
	wrong := &agentpb.ProjectEvidenceIndexLease{Generation: lease.Generation, Owner: lease.Owner, Epoch: lease.Epoch + 1}
	_, err = projectDispatch.PrepareProjectEvidenceIndexPage(ctx, wrong)
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	prepared, err := projectDispatch.PrepareProjectEvidenceIndexPage(ctx, lease)
	require.NoError(t, err)
	require.Len(t, prepared.GetVectors(), 2)
	expectedVectors := make(map[string][]float32, len(prepared.GetVectors()))
	for _, item := range prepared.GetVectors() {
		require.Empty(t, item.GetValues())
		require.NotEmpty(t, item.GetTextToEmbed())
		ref := item.GetReference()
		if ref.GetId() == target.String() {
			passage, err = ep.ReadEmbeddingPassage(db, project, evidence.Reference{Kind: ref.GetKind(), ID: target, Part: int(ref.GetPart()), Version: ref.GetVersion()})
			require.NoError(t, err)
			require.Contains(t, passage.Text, "轮船穿过浓雾")
		}
		doc := &agentpb.ProjectEvidenceEmbeddingPlanRequest{
			Identity: actorIdentity, DispatchId: uuid.NewString(), IdempotencyKey: uuid.NewString(), ModelKey: model.Name,
			ModelReleaseId: policy.ReleaseID.String(), Generation: policy.Generation.String(), Purpose: "document",
			Profile: ep.Profile, SourceReference: ref, Text: item.GetTextToEmbed(),
		}
		_, err = projectDispatch.ResolveProjectEvidenceEmbeddingPlan(ctx, doc)
		require.Equal(t, codes.InvalidArgument, status.Code(err))
		doc.IndexLease = lease
		vector := make([]float32, gd.EmbeddingDimensions)
		if ref.GetId() == target.String() {
			vector[0] = 1
		} else {
			vector[1] = 1
		}
		settleEvidenceFixture(ctx, t, projectDispatch, doc, vector)
		expectedVectors[item.GetVectorId()] = vector
		ids = append(ids, item.GetVectorId())
	}
	replay, err := projectDispatch.PrepareProjectEvidenceIndexPage(ctx, lease)
	require.NoError(t, err)
	require.Len(t, replay.GetVectors(), 2)
	for _, replayed := range replay.GetVectors() {
		require.Equal(t, expectedVectors[replayed.GetVectorId()], replayed.GetValues())
	}
	ack := &agentpb.CommitProjectEvidenceIndexPageRequest{Lease: lease, VectorIds: ids}
	t.Run("withdrawn source cannot be acknowledged", func(t *testing.T) {
		abort := errors.New("rollback source withdrawal fixture")
		err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			require.NoError(t, tx.Exec("UPDATE canvas.node SET is_delete=true WHERE id=?", target).Error)
			_, err := (&aigateway.Runtime{DB: tx}).DispatchControlPlane().CommitProjectEvidenceIndexPage(ctx, ack)
			require.Equal(t, codes.FailedPrecondition, status.Code(err))
			return abort
		})
		require.ErrorIs(t, err, abort)
	})
	for range 2 {
		receipt, err := projectDispatch.CommitProjectEvidenceIndexPage(ctx, ack)
		require.NoError(t, err)
		require.EqualValues(t, len(ids), receipt.GetAccepted())
	}
	require.NoError(t, leaseStore.Reschedule(ctx, *claim, time.Now()))
	claim, err = leaseStore.Claim(ctx, []string{kind}, "project-index-fixture", time.Minute)
	require.NoError(t, err)
	require.NotNil(t, claim)
	lease = &agentpb.ProjectEvidenceIndexLease{Generation: lease.Generation, Owner: claim.Owner, Epoch: claim.Epoch}
	ready, err := projectDispatch.PrepareProjectEvidenceIndexPage(ctx, lease)
	require.NoError(t, err)
	require.Empty(t, ready.GetVectors())
	require.True(t, ready.GetKeepPolling())
	activeStatus, err := ep.ReadPolicyStatus(db, project)
	require.NoError(t, err)
	require.True(t, activeStatus.Ready)
	require.EqualValues(t, 2, activeStatus.Indexed)
	require.EqualValues(t, 2, activeStatus.Spent)
	t.Run("operator reads failed state only for the current service owner", func(t *testing.T) {
		abort := errors.New("rollback parked task fixture")
		err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			lifecycleFixtureSQL(t, tx, `INSERT INTO infra.task_work(service_owner,kind,business_id,next_run_at,failed_at)
				VALUES('execution',?,?,statement_timestamp(),statement_timestamp())`, ep.AgentIndexTask, policy.Generation.String())
			status, err := ep.ReadPolicyStatus(tx, project)
			require.NoError(t, err)
			require.False(t, status.WorkerFailed)
			lifecycleFixtureSQL(t, tx, `UPDATE infra.task_work SET failed_at=statement_timestamp()
				WHERE service_owner='legacy' AND kind=? AND business_id=?`, ep.AgentIndexTask, policy.Generation.String())
			status, err = ep.ReadPolicyStatus(tx, project)
			require.NoError(t, err)
			require.True(t, status.WorkerFailed)
			return abort
		})
		require.ErrorIs(t, err, abort)
	})
	indexContext, err := projectDispatch.GetProjectEvidenceIndexContext(ctx, contextReq)
	require.NoError(t, err)
	require.True(t, indexContext.GetAgentIndexReady())
	require.Equal(t, policy.Generation.String(), indexContext.GetGeneration())
	require.Equal(t, model.ID.String(), indexContext.GetModelReleaseId())
	require.Equal(t, model.Name, indexContext.GetModelKey())
	require.Equal(t, ep.Profile, indexContext.GetProfile())
	require.EqualValues(t, gd.EmbeddingDimensions, indexContext.GetEmbeddingDimensions())
	t.Run("archival pauses the Agent task without losing the generation", func(t *testing.T) {
		lifecycleFixtureSQL(t, db, "UPDATE workspace.project SET status='archived' WHERE id=?", project)
		t.Cleanup(func() { lifecycleFixtureSQL(t, db, "UPDATE workspace.project SET status='active' WHERE id=?", project) })
		archived, err := ep.ReadPolicyStatus(db, project)
		require.NoError(t, err)
		require.False(t, archived.Ready)
		require.Equal(t, &policy.Generation, archived.Generation)
		_, err = projectDispatch.PrepareProjectEvidenceIndexPage(ctx, lease)
		require.Equal(t, codes.Unavailable, status.Code(err), "restore must not require a new task")
	})
	candidateInput := &agentpb.ValidateProjectEvidenceCandidatesRequest{
		Identity: actorIdentity, Generation: policy.Generation.String(), ModelReleaseId: model.ID.String(),
		Profile: ep.Profile, VectorIds: append(ids, uuid.NewString()), Kinds: []string{"canvas_node"},
	}
	confirmed, err := projectDispatch.ValidateProjectEvidenceCandidates(ctx, candidateInput)
	require.NoError(t, err)
	require.Len(t, confirmed.GetCandidates(), 1)
	require.Equal(t, target.String(), confirmed.GetCandidates()[0].GetReference().GetId())
	require.Equal(t, passage.Version, confirmed.GetCandidates()[0].GetReference().GetVersion())
	t.Run("withdrawal blocks original reads and reconciles late vector writes", func(t *testing.T) {
		// The source changes before the worker sees it. A test-only rollback preserves the fixture.
		testRollback := errors.New("rollback cleanup fixture")
		err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			oldID := confirmed.GetCandidates()[0].GetVectorId()
			newID := uuid.NewString()
			ref := evidence.Reference{Kind: "canvas_node", ID: target, Part: passage.Part, Version: passage.Version}
			oldVector, err := uuid.Parse(oldID)
			require.NoError(t, err)
			boundary := agentwire.NewBoundary(tx, nil)
			run := agent.Admission{RootRunID: uuid.New(), SessionID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(), ContentHash: agent.Hash([]byte("vector-read")), Scope: agent.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project}}
			require.NoError(t, boundary.Store.AdmitRun(ctx, run))
			readReceipt := func(callID, vectorID string) evidence.Result {
				t.Helper()
				grant, err := boundary.Store.RegisterGrant(ctx, agent.GrantRequest{RootRunID: run.RootRunID, SubmissionID: run.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
				require.NoError(t, err)
				input, err := json.Marshal(struct {
					evidence.Reference
					VectorID string `json:"vector_id"`
				}{ref, vectorID})
				require.NoError(t, err)
				receipt, err := boundary.AtomicTool(ctx, evidence.ReadTool, agent.CallInput{Grant: grant, Call: agent.CallIdentity{TaskID: "rag", CallID: callID, CheckpointID: "candidate", Attempt: 1, ContractVersion: "v1", InputHash: agent.Hash(input)}, Input: input})
				require.NoError(t, err)
				var got evidence.Result
				require.NoError(t, json.Unmarshal(receipt.Result, &got))
				return got
			}
			require.Len(t, readReceipt("before-withdrawal", oldID).Items, 1)
			require.Empty(t, readReceipt("unknown-vector", newID).Items)
			opened, err := ep.ReadAgentCandidate(tx, project, oldVector, ref)
			require.NoError(t, err)
			require.Len(t, opened.Items, 1)
			wrong, err := ep.ReadAgentCandidate(tx, project, uuid.New(), ref)
			require.NoError(t, err)
			require.Empty(t, wrong.Items)
			outage := errors.New("rollback model route outage fixture")
			err = tx.Transaction(func(outageTx *gorm.DB) error {
				require.NoError(t, outageTx.Exec("UPDATE ai.credential SET state='revoked' WHERE id=?", route.Credential).Error)
				_, err := ep.RecheckAgentVectors(outageTx, 32)
				require.NoError(t, err)
				blocked, err := ep.ReadAgentCandidate(outageTx, project, oldVector, ref)
				require.NoError(t, err)
				require.Empty(t, blocked.Items, "an unavailable release cannot authorize a vector read")
				var retired bool
				require.NoError(t, outageTx.Raw("SELECT retired_at IS NOT NULL FROM workspace.agent_evidence_vector_manifest WHERE vector_id=?", oldID).Row().Scan(&retired))
				require.False(t, retired, "a temporary route outage must not retire the last active incarnation")
				return outage
			})
			require.ErrorIs(t, err, outage)
			require.NoError(t, tx.Exec("UPDATE workspace.agent_evidence_vector_manifest SET next_check_at=clock_timestamp() WHERE vector_id=?", oldID).Error)
			require.NoError(t, tx.Exec("UPDATE canvas.node SET is_delete=true WHERE id=?", target).Error)
			control := (&aigateway.Runtime{DB: tx}).DispatchControlPlane()
			withdrawn, err := control.ValidateProjectEvidenceCandidates(ctx, candidateInput)
			require.NoError(t, err)
			require.Empty(t, withdrawn.GetCandidates())
			blocked, err := ep.ReadAgentCandidate(tx, project, oldVector, ref)
			require.NoError(t, err)
			require.Empty(t, blocked.Items)
			require.Empty(t, readReceipt("after-withdrawal", oldID).Items)

			const cleanupKind = "project.evidence_agent_vector_cleanup"
			vectors := map[string]bool{oldID: true, newID: true}
			failDelete := true
			handlers := make(map[string]taskruntime.Handler)
			clean := evidenceCleaner(func(_ context.Context, req *agentpb.CleanupProjectEvidenceVectorsRequest) error {
				require.Equal(t, []string{oldID}, req.GetVectorIds())
				require.Equal(t, project.String(), req.GetScope().GetProjectId())
				require.Equal(t, actor.OrgID.String(), req.GetScope().GetOrgId())
				require.Equal(t, model.ID.String(), req.GetScope().GetModelReleaseId())
				require.Equal(t, policy.Generation.String(), req.GetScope().GetGeneration())
				require.Equal(t, ep.Profile, req.GetScope().GetProfile())
				if failDelete {
					return errors.New("Agent unavailable")
				}
				delete(vectors, oldID)
				return nil
			})
			require.NoError(t, aigateway.RegisterEvidenceCleanupWorker(ctx, tx, handlers, clean))
			sweep, err := taskruntime.NewStore(tx).ForBusiness("periodic").Claim(ctx, []string{cleanupKind}, "agent-cleanup-test", time.Minute)
			require.NoError(t, err)
			require.NotNil(t, sweep)
			_, err = handlers[cleanupKind](ctx, *sweep)
			require.NoError(t, err)
			var retired bool
			require.NoError(t, tx.Raw("SELECT retired_at IS NOT NULL FROM workspace.agent_evidence_vector_manifest WHERE vector_id=?", oldID).Row().Scan(&retired))
			require.True(t, retired, "an obsolete Agent incarnation must be retired")
			makeDue := func() {
				require.NoError(t, tx.Exec("UPDATE workspace.agent_evidence_vector_manifest SET next_check_at=clock_timestamp() WHERE vector_id=?", oldID).Error)
			}
			makeDue()
			_, err = handlers[cleanupKind](ctx, *sweep)
			require.NoError(t, err)
			require.True(t, vectors[oldID], "outage leaves a retryable tombstone")
			failDelete = false
			for range 2 {
				makeDue()
				_, err = handlers[cleanupKind](ctx, *sweep)
				require.NoError(t, err)
				require.False(t, vectors[oldID])
				require.True(t, vectors[newID], "never delete the new incarnation")
				// Recreate the external race: a delayed upsert can land after delete.
				vectors[oldID] = true
			}
			return testRollback
		})
		require.ErrorIs(t, err, testRollback)
	})
	projectPlanInput := &agentpb.ProjectEvidenceEmbeddingPlanRequest{
		Identity: &agentpb.Identity{
			ActorId: actor.ID.String(), OrgId: actor.OrgID.String(), ScopeId: actor.ScopeID.String(), ProjectId: project.String(),
		},
		DispatchId: uuid.NewString(), IdempotencyKey: "rag/project-query/contract-check",
		ModelKey: model.Name, ModelReleaseId: policy.ReleaseID.String(), Generation: policy.Generation.String(),
		Purpose: "query", Profile: ep.Profile, Text: "授权预算合同测试",
	}
	projectPlan, err := projectDispatch.ResolveProjectEvidenceEmbeddingPlan(ctx, projectPlanInput)
	require.NoError(t, err)
	require.Equal(t, policy.ReleaseID.String(), projectPlan.GetModelReleaseId())
	require.NotEmpty(t, projectPlan.GetFreezeId())
	require.Len(t, projectPlan.GetCandidates(), 1)
	require.Equal(t, "ark-embedding", projectPlan.GetCandidates()[0].GetProtocol())
	require.EqualValues(t, gd.EmbeddingDimensions, projectPlan.GetEmbeddingDimensions())
	require.Equal(t, model.MaxInput, projectPlan.GetMaxInputTokens())
	require.Contains(t, projectPlan.GetEmbeddingInstruction(), "Target_modality: text.")
	replayPlan, err := projectDispatch.ResolveProjectEvidenceEmbeddingPlan(ctx, projectPlanInput)
	require.NoError(t, err)
	require.Empty(t, replayPlan.GetCandidates(), "retry must not issue a second supplier grant")
	_, err = projectDispatch.SettleDispatch(ctx, &agentpb.SettleDispatchRequest{
		Identity: projectPlanInput.Identity, FreezeId: projectPlan.GetFreezeId(), Status: "failed_pre_send",
	})
	require.Equal(t, codes.PermissionDenied, status.Code(err), "generic settlement cannot release a project hold")
	var projectRequest struct {
		RunID  uuid.UUID
		Origin string
	}
	require.NoError(t, db.Raw("SELECT run_id,origin FROM ai.request WHERE id=?", projectPlan.GetFreezeId()).Scan(&projectRequest).Error)
	require.Equal(t, policy.BudgetID, projectRequest.RunID)
	require.Equal(t, gd.EmbeddingOrigin, projectRequest.Origin)
	var held, spent int64
	require.NoError(t, db.Raw("SELECT held,spent FROM ai.budget WHERE scope_id=? AND id=?", actor.ScopeID, policy.BudgetID).Row().Scan(&held, &spent))
	require.Positive(t, held)
	require.EqualValues(t, 2, spent)
	projectSettlement := &agentpb.ProjectEvidenceEmbeddingSettleRequest{
		Identity: projectPlanInput.Identity, DispatchId: projectPlanInput.DispatchId,
		AttemptId: projectPlan.GetProjectAttemptId(), FreezeId: projectPlan.GetFreezeId(),
		ChannelId: projectPlan.GetCandidates()[0].GetChannelId(), CredentialVersion: projectPlan.GetCandidates()[0].GetCredentialVersion(),
		PurchaseRevision: projectPlan.GetCandidates()[0].GetPurchaseRevision(), Status: "failed_pre_send",
	}
	settled, err := projectDispatch.SettleProjectEvidenceEmbedding(ctx, projectSettlement)
	require.NoError(t, err)
	require.Equal(t, "released", settled.GetSettlementStatus())
	settled, err = projectDispatch.SettleProjectEvidenceEmbedding(ctx, projectSettlement)
	require.NoError(t, err)
	require.Equal(t, "released", settled.GetSettlementStatus(), "settlement replay must remain idempotent")
	require.NoError(t, db.Raw("SELECT held,spent FROM ai.budget WHERE scope_id=? AND id=?", actor.ScopeID, policy.BudgetID).Row().Scan(&held, &spent))
	require.Zero(t, held)
	require.EqualValues(t, 2, spent)
	t.Run("late project receipt settles the frozen attempt and replays its vector", func(t *testing.T) {
		const query = "已出站后收到可对账的原始向量"
		rollback := errors.New("rollback paid embedding fixture")
		err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			control := (&aigateway.Runtime{DB: tx, Keys: arkKeys{}}).DispatchControlPlane()
			input := &agentpb.ProjectEvidenceEmbeddingPlanRequest{
				Identity: projectPlanInput.Identity, DispatchId: uuid.NewString(), IdempotencyKey: "rag/fixture/late-outcome",
				ModelKey: model.Name, ModelReleaseId: policy.ReleaseID.String(), Generation: policy.Generation.String(),
				Purpose: "query", Profile: ep.Profile, Text: query,
			}
			plan, err := control.ResolveProjectEvidenceEmbeddingPlan(ctx, input)
			require.NoError(t, err)
			require.Len(t, plan.GetCandidates(), 1)
			candidate := plan.GetCandidates()[0]
			receipt := &agentpb.ProjectEvidenceEmbeddingSettleRequest{
				Identity: input.Identity, DispatchId: input.DispatchId, FreezeId: plan.GetFreezeId(), AttemptId: plan.GetProjectAttemptId(),
				ChannelId: candidate.GetChannelId(), CredentialVersion: candidate.GetCredentialVersion(), PurchaseRevision: candidate.GetPurchaseRevision(), Status: "unknown",
			}
			unknown, err := control.SettleProjectEvidenceEmbedding(ctx, receipt)
			require.NoError(t, err)
			require.Equal(t, "reconciliation_required", unknown.GetSettlementStatus())
			replay, err := control.ResolveProjectEvidenceEmbeddingPlan(ctx, input)
			require.NoError(t, err)
			require.Equal(t, "unknown", replay.GetProjectState())
			require.Empty(t, replay.GetCandidates())
			vector := make([]float32, gd.EmbeddingDimensions)
			vector[0] = 1
			receipt.Status, receipt.ProviderRequestId, receipt.Vector = "succeeded", uuid.NewString(), vector
			receipt.Usage = &agentpb.GatewayNormalizedUsage{InputTokens: 22, TotalTokens: 22, Source: "provider_usage"}
			revision := receipt.PurchaseRevision
			receipt.PurchaseRevision = "999999"
			_, err = control.SettleProjectEvidenceEmbedding(ctx, receipt)
			require.Equal(t, codes.FailedPrecondition, status.Code(err))
			receipt.PurchaseRevision = revision
			for range 2 {
				outcome, err := control.SettleProjectEvidenceEmbedding(ctx, receipt)
				require.NoError(t, err)
				require.Equal(t, "settled", outcome.GetSettlementStatus())
			}
			replay, err = control.ResolveProjectEvidenceEmbeddingPlan(ctx, input)
			require.NoError(t, err)
			require.Equal(t, vector, replay.GetSettledVector())
			require.Empty(t, replay.GetCandidates())
			var charged int64
			require.NoError(t, tx.Raw("SELECT spent FROM ai.budget WHERE scope_id=? AND id=?", actor.ScopeID, policy.BudgetID).Row().Scan(&charged))
			require.EqualValues(t, 3, charged, "late receipt and repeat settlement charge exactly once")
			return rollback
		})
		require.ErrorIs(t, err, rollback)
	})
	require.NoError(t, aigateway.ConfigureEvidence(ctx, db, project, actor.ID, spent, true))
	_, err = projectDispatch.ResolveProjectEvidenceEmbeddingPlan(ctx, &agentpb.ProjectEvidenceEmbeddingPlanRequest{
		Identity: actorIdentity, DispatchId: uuid.NewString(), IdempotencyKey: uuid.NewString(),
		ModelKey: model.Name, ModelReleaseId: policy.ReleaseID.String(), Generation: policy.Generation.String(),
		Purpose: "query", Profile: ep.Profile, Text: "无剩余预算时禁止生成",
	})
	require.Error(t, err, "no new supplier grant once the project allowance is exhausted")
	require.NoError(t, aigateway.ConfigureEvidence(ctx, db, project, actor.ID, 12, true))

	b := agentwire.NewBoundary(db, nil)
	scope := agent.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project}
	run := agent.Admission{RootRunID: uuid.New(), SessionID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(), ContentHash: agent.Hash([]byte("rag")), Scope: scope}
	require.NoError(t, b.Store.AdmitRun(ctx, run))
	token := "isolated-project-rag-business-token"
	router := gin.New()
	b.BusinessHandler(token).Register(router)
	invokeQuery := func(query evidence.Query, id string) (int, evidence.Result) {
		t.Helper()
		// A running Agent renews its short grant before each model/tool step.
		grant, err := b.Store.RegisterGrant(ctx, agent.GrantRequest{RootRunID: run.RootRunID, SubmissionID: run.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
		require.NoError(t, err)
		raw, _ := json.Marshal(query)
		in := agent.CallInput{Grant: grant, Call: agent.CallIdentity{TaskID: "rag", CallID: id, CheckpointID: "verified", Attempt: 1, ContractVersion: "v1", InputHash: agent.Hash(raw)}, Input: raw}
		body, _ := json.Marshal(in)
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/internal/agent-business/tools/"+evidence.SearchTool+"/execute", bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Agent-Audience", "agent-business")
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		var result evidence.Result
		if w.Code == 200 {
			var receipt agent.CallReceipt
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &receipt))
			require.Equal(t, agent.CallStatusCompleted, receipt.Status)
			require.NoError(t, json.Unmarshal(receipt.Result, &result))
		}
		return w.Code, result
	}

	checkLexical := func() {
		t.Helper()
		code, exact := invokeQuery(evidence.Query{Text: "晨渡", Kinds: []string{"canvas_node"}}, uuid.NewString())
		require.Equal(t, http.StatusOK, code)
		require.Equal(t, "lexical", exact.RetrievalMode)
		require.Len(t, exact.Items, 1)
		require.Equal(t, target, exact.Items[0].ID)
		require.False(t, exact.SemanticEligible)
		code, miss := invokeQuery(evidence.Query{Text: "看不清远岸的那幕", Kinds: []string{"canvas_node"}}, uuid.NewString())
		require.Equal(t, http.StatusOK, code)
		require.Empty(t, miss.Items, "Go MCP never queries Milvus even when the project funds Agent retrieval")
		require.True(t, miss.SemanticEligible)
		code, local := invokeQuery(evidence.Query{Text: "尚无原文的分集描述", Kinds: []string{"episode"}}, uuid.NewString())
		require.Equal(t, http.StatusOK, code)
		require.False(t, local.SemanticEligible)
	}
	checkLexical()
	t.Run("Agent rebuilds through Temporal and rolls back to lexical", func(t *testing.T) {
		acceptAgentIndex(t, db, runtime, policy, ids, os.Getenv("GLOWLOOM_TEST_MILVUS_ORIGIN"), checkLexical)
	})
}

// settleEvidenceFixture provides an explicit simulated supplier result. The test never contacts a paid supplier.
func settleEvidenceFixture(ctx context.Context, t *testing.T, control interface {
	ResolveProjectEvidenceEmbeddingPlan(context.Context, *agentpb.ProjectEvidenceEmbeddingPlanRequest) (*agentpb.ResolveDispatchPlanResponse, error)
	SettleProjectEvidenceEmbedding(context.Context, *agentpb.ProjectEvidenceEmbeddingSettleRequest) (*agentpb.SettleDispatchResponse, error)
}, doc *agentpb.ProjectEvidenceEmbeddingPlanRequest, vector []float32) {
	t.Helper()
	plan, err := control.ResolveProjectEvidenceEmbeddingPlan(ctx, doc)
	require.NoError(t, err)
	require.Len(t, plan.GetCandidates(), 1)
	route := plan.GetCandidates()[0]
	out, err := control.SettleProjectEvidenceEmbedding(ctx, &agentpb.ProjectEvidenceEmbeddingSettleRequest{
		Identity: doc.GetIdentity(), DispatchId: doc.GetDispatchId(), FreezeId: plan.GetFreezeId(), AttemptId: plan.GetProjectAttemptId(),
		Status: "succeeded", ChannelId: route.GetChannelId(), CredentialVersion: route.GetCredentialVersion(), PurchaseRevision: route.GetPurchaseRevision(),
		ProviderRequestId: uuid.NewString(), Vector: vector,
		Usage: &agentpb.GatewayNormalizedUsage{InputTokens: 22, TotalTokens: 22, Source: "provider_usage"},
	})
	require.NoError(t, err)
	require.Equal(t, "settled", out.GetSettlementStatus())
}
