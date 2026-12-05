package workspace_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/milvus"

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
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	gd "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

type arkKeys struct{}

func (arkKeys) Open(string, uuid.UUID, uuid.UUID, []byte) ([]byte, error) {
	return []byte(`{"api_key":"fixture"}`), nil
}

type shadowCleaner func(context.Context, *agentpb.CleanupProjectEvidenceVectorsRequest) error

func (clean shadowCleaner) CleanupProjectEvidenceVectors(ctx context.Context, req *agentpb.CleanupProjectEvidenceVectorsRequest) error {
	return clean(ctx, req)
}

type embeddingTransport func(*http.Request) (*http.Response, error)

func (f embeddingTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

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
	sends := 0
	invalidReply := false
	var outageQuery string
	transport := embeddingTransport(func(req *http.Request) (*http.Response, error) {
		require.Equal(t, "ark.cn-beijing.volces.com", req.Host)
		require.Equal(t, "/api/v3/embeddings/multimodal", req.URL.Path)
		require.Equal(t, "Bearer fixture", req.Header.Get("Authorization"))
		var in struct {
			Model, Instructions string
			Dimensions          int
			Input               []struct{ Type, Text string }
		}
		require.NoError(t, json.NewDecoder(req.Body).Decode(&in))
		require.Len(t, in.Input, 1)
		require.Equal(t, "text", in.Input[0].Type)
		require.Equal(t, gd.EmbeddingDimensions, in.Dimensions)
		require.Equal(t, gd.EmbeddingModel, in.Model)
		vector := make([]float32, in.Dimensions)
		if strings.Contains(in.Input[0].Text, "浓雾") || in.Input[0].Text == "看不清远岸的那幕" {
			vector[0] = 1
		} else {
			vector[1] = 1
		}
		if in.Input[0].Text == "看不清远岸的那幕" || in.Input[0].Text == "完全无关" || in.Input[0].Text == outageQuery {
			require.Contains(t, in.Instructions, "Target_modality")
		} else {
			require.Contains(t, in.Instructions, "Compress")
		}
		sends++
		if invalidReply {
			vector = vector[:3]
		}
		body, _ := json.Marshal(map[string]any{"model": in.Model, "id": uuid.NewString(), "data": map[string]any{"embedding": vector}, "usage": map[string]int{"prompt_tokens": 22, "total_tokens": 22}})
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader(body)), Header: http.Header{}}, nil
	})
	milvusOrigin := os.Getenv("GLOWLOOM_TEST_MILVUS_ORIGIN")
	provisionLegacyEvidenceCollection(ctx, t, milvusOrigin)
	index, err := milvus.New(milvusOrigin, "")
	require.NoError(t, err)
	runtime := &aigateway.Runtime{DB: db, Keys: arkKeys{}, Vectors: index, Provider: provider.New(arkKeys{}, &http.Client{Transport: transport}).WithLookup(func(context.Context, string, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("8.8.8.8")}, nil
	})}
	require.NoError(t, aigateway.ConfigureEvidence(ctx, db, project, actor.ID, 12, true))
	var policy ep.Policy
	require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SET LOCAL ROLE glowloom_app").Error; err != nil {
			return err
		}
		var err error
		policy, err = ep.ReadPolicy(tx, project)
		return err
	}))
	require.Equal(t, model.ID, policy.ReleaseID)
	store := taskruntime.NewStore(db).ForBusiness(policy.Generation.String())
	job, err := store.Claim(ctx, []string{ep.IndexTask}, "rag-test", scenarioTimeout)
	require.NoError(t, err)
	require.NotNil(t, job)
	for range 3 {
		_, err = runtime.IndexEvidence(ctx, *job)
		require.NoError(t, err)
	}
	require.Equal(t, 2, sends, "one project brief and one node encoded once")
	activeStatus, err := ep.ReadPolicyStatus(db, project)
	require.NoError(t, err)
	require.True(t, activeStatus.Ready)
	require.Equal(t, model.Name, activeStatus.ModelKey)
	require.Equal(t, &policy.Generation, activeStatus.Generation)
	require.Equal(t, &model.ID, activeStatus.ActiveReleaseID)
	require.EqualValues(t, 2, activeStatus.Indexed)
	require.EqualValues(t, 2, activeStatus.Spent)
	projectDispatch := runtime.DispatchControlPlane()
	t.Run("Agent source pages require their own current lease", func(t *testing.T) {
		read := &agentpb.ReadProjectEvidenceIndexBatchRequest{
			Generation: policy.Generation.String(), Owner: job.Owner, Epoch: job.Epoch, PageSize: 1,
		}
		_, err := projectDispatch.ReadProjectEvidenceIndexBatch(ctx, read)
		require.Equal(t, codes.PermissionDenied, status.Code(err), "the legacy Go lease cannot read an Agent batch")
		const kind = "project.evidence_agent_index"
		require.ErrorIs(t, aigateway.ScheduleEvidenceShadow(ctx, db, project, uuid.New()), gd.ErrForbidden)
		require.NoError(t, aigateway.ScheduleEvidenceShadow(ctx, db, project, actor.ID))
		leaseStore := taskruntime.NewStore(db).ForBusiness(policy.Generation.String())
		claim, err := leaseStore.Claim(ctx, []string{kind}, "agent-source-test", time.Minute)
		require.NoError(t, err)
		require.NotNil(t, claim)
		read.Owner, read.Epoch = claim.Owner, claim.Epoch
		first, err := projectDispatch.ReadProjectEvidenceIndexBatch(ctx, read)
		require.NoError(t, err)
		require.Len(t, first.GetPassages(), 1)
		require.NotNil(t, first.GetNextAfter())
		require.Equal(t, project.String(), first.GetIdentity().GetProjectId())
		require.Equal(t, model.ID.String(), first.GetModelReleaseId())
		require.Equal(t, "brief", first.GetPassages()[0].GetReference().GetKind())
		read.After = first.GetNextAfter()
		second, err := projectDispatch.ReadProjectEvidenceIndexBatch(ctx, read)
		require.NoError(t, err)
		require.Len(t, second.GetPassages(), 1)
		passage := second.GetPassages()[0]
		require.Equal(t, target.String(), passage.GetReference().GetId())
		require.Len(t, passage.GetReference().GetVersion(), 64)
		require.Contains(t, passage.GetText(), "轮船穿过浓雾")
		require.Nil(t, second.GetNextAfter())

		lease := &agentpb.ProjectEvidenceIndexLease{Generation: read.Generation, Owner: read.Owner, Epoch: read.Epoch}
		prepared, err := projectDispatch.PrepareProjectEvidenceShadowPage(ctx, lease)
		require.NoError(t, err)
		require.Len(t, prepared.GetVectors(), 2)
		require.Len(t, prepared.GetVectors()[0].GetValues(), gd.EmbeddingDimensions)
		replayed, err := projectDispatch.PrepareProjectEvidenceShadowPage(ctx, lease)
		require.NoError(t, err)
		require.Equal(t, prepared.GetVectors()[0].GetVectorId(), replayed.GetVectors()[0].GetVectorId())
		ack := &agentpb.CommitProjectEvidenceShadowPageRequest{
			Lease: lease, VectorIds: []string{prepared.GetVectors()[0].GetVectorId(), prepared.GetVectors()[1].GetVectorId()},
		}
		candidateInput := &agentpb.ValidateProjectEvidenceCandidatesRequest{
			Identity:   &agentpb.Identity{ActorId: actor.ID.String(), OrgId: actor.OrgID.String(), ScopeId: actor.ScopeID.String(), ProjectId: project.String()},
			Generation: policy.Generation.String(), ModelReleaseId: model.ID.String(), Profile: ep.Profile,
			VectorIds: []string{ack.VectorIds[1], ack.VectorIds[0]}, Kinds: []string{"canvas_node"},
		}
		unconfirmed, err := projectDispatch.ValidateProjectEvidenceCandidates(ctx, candidateInput)
		require.NoError(t, err)
		require.Empty(t, unconfirmed.GetCandidates(), "Milvus candidates require a Go acknowledgement")
		t.Run("withdrawn source cannot be acknowledged", func(t *testing.T) {
			testRollback := errors.New("roll back isolated source withdrawal")
			err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
				require.NoError(t, tx.Exec("UPDATE canvas.node SET is_delete=true WHERE id=?", target).Error)
				control := (&aigateway.Runtime{DB: tx}).DispatchControlPlane()
				result, err := control.CommitProjectEvidenceShadowPage(ctx, ack)
				require.Equal(t, codes.FailedPrecondition, status.Code(err))
				require.Nil(t, result)
				var confirmed int64
				require.NoError(t, tx.Raw("SELECT count(*) FROM workspace.agent_evidence_vector_manifest WHERE project_id=? AND indexed", project).Row().Scan(&confirmed))
				require.Zero(t, confirmed, "failure rolls back the complete page")
				return testRollback
			})
			require.ErrorIs(t, err, testRollback)
		})
		for range 2 {
			receipt, err := projectDispatch.CommitProjectEvidenceShadowPage(ctx, ack)
			require.NoError(t, err)
			require.EqualValues(t, 2, receipt.GetAccepted())
		}
		confirmed, err := projectDispatch.ValidateProjectEvidenceCandidates(ctx, candidateInput)
		require.NoError(t, err)
		require.Len(t, confirmed.GetCandidates(), 1)
		require.Equal(t, target.String(), confirmed.GetCandidates()[0].GetReference().GetId())
		require.Equal(t, passage.GetReference().GetVersion(), confirmed.GetCandidates()[0].GetReference().GetVersion())
		t.Run("withdrawal blocks original reads and reconciles late vector writes", func(t *testing.T) {
			// The source changes before either vector worker sees it. A test-only
			// rollback leaves the outer RAG baseline unchanged.
			testRollback := errors.New("rollback cleanup fixture")
			err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
				oldID := confirmed.GetCandidates()[0].GetVectorId()
				newID := uuid.NewString()
				ref := evidence.Reference{Kind: "canvas_node", ID: target, Part: int(passage.GetReference().GetPart()), Version: passage.GetReference().GetVersion()}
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
				clean := shadowCleaner(func(_ context.Context, req *agentpb.CleanupProjectEvidenceVectorsRequest) error {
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
				require.True(t, retired, "the cleanup sweep must not depend on the legacy writer")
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
		candidateInput.Identity.ActorId = uuid.NewString()
		denied, err := projectDispatch.ValidateProjectEvidenceCandidates(ctx, candidateInput)
		require.Equal(t, codes.PermissionDenied, status.Code(err))
		require.Nil(t, denied)
		next, err := projectDispatch.PrepareProjectEvidenceShadowPage(ctx, lease)
		require.NoError(t, err)
		require.Empty(t, next.GetVectors())
		require.Equal(t, 2, sends, "shadow preparation never dispatches a paid request")
		read.Epoch++
		wrongEpoch, err := projectDispatch.ReadProjectEvidenceIndexBatch(ctx, read)
		require.Equal(t, codes.PermissionDenied, status.Code(err))
		require.Nil(t, wrongEpoch)
		read.Epoch = claim.Epoch
		require.NoError(t, taskruntime.RequestStop(ctx, db, kind, map[string]uuid.UUID{"project_id": project}))
		stopped, err := projectDispatch.ReadProjectEvidenceIndexBatch(ctx, read)
		require.Equal(t, codes.PermissionDenied, status.Code(err))
		require.Nil(t, stopped)
		staleReceipt, err := projectDispatch.CommitProjectEvidenceShadowPage(ctx, ack)
		require.Equal(t, codes.PermissionDenied, status.Code(err))
		require.Nil(t, staleReceipt)
		require.NoError(t, leaseStore.Complete(ctx, *claim))
		stale, err := projectDispatch.ReadProjectEvidenceIndexBatch(ctx, read)
		require.Equal(t, codes.PermissionDenied, status.Code(err))
		require.Nil(t, stale)
	})
	indexContext, err := projectDispatch.GetProjectEvidenceIndexContext(ctx, &agentpb.ProjectEvidenceIndexContextRequest{
		Identity: &agentpb.Identity{ActorId: actor.ID.String(), OrgId: actor.OrgID.String(), ScopeId: actor.ScopeID.String(), ProjectId: project.String()},
	})
	require.NoError(t, err)
	require.True(t, indexContext.GetReady())
	require.False(t, indexContext.GetAgentIndexReady(), "Agent reader must stay dark until backfill/canary activates it")
	require.Equal(t, policy.Generation.String(), indexContext.GetGeneration())
	require.Equal(t, model.ID.String(), indexContext.GetModelReleaseId())
	require.Equal(t, model.Name, indexContext.GetModelKey())
	require.Equal(t, ep.Profile, indexContext.GetProfile())
	require.EqualValues(t, gd.EmbeddingDimensions, indexContext.GetEmbeddingDimensions())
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
	_, err = projectDispatch.ResolveProjectEvidenceEmbeddingPlan(ctx, projectPlanInput)
	require.Equal(t, codes.FailedPrecondition, status.Code(err), "retry must not issue a second supplier grant")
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
		AttemptId: uuid.NewString(), FreezeId: projectPlan.GetFreezeId(),
		ChannelId: projectPlan.GetCandidates()[0].GetChannelId(), CredentialVersion: projectPlan.GetCandidates()[0].GetCredentialVersion(),
		PricingVersionId: projectPlan.GetCandidates()[0].GetPricingVersionId(), Status: "failed_pre_send",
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
	lifecycleFixtureSQL(t, db, "UPDATE workspace.project SET status='archived' WHERE id=?", project)
	archivedStatus, err := ep.ReadPolicyStatus(db, project)
	require.NoError(t, err)
	require.True(t, archivedStatus.Enabled)
	require.False(t, archivedStatus.Ready)
	require.NoError(t, db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		require.NoError(t, tx.Exec("SET LOCAL ROLE glowloom_app").Error)
		var restoreAttempted bool
		var restoreErr error
		const restoreProbe = "test:evidence_restore_during_sweep"
		callbacks := tx.Callback().Row()
		require.NoError(t, callbacks.After("gorm:row").Register(restoreProbe, func(query *gorm.DB) {
			sql := query.Statement.SQL.String()
			if restoreAttempted || !strings.Contains(sql, "workspace.evidence_semantic_policy") || !strings.Contains(sql, "FOR SHARE") {
				return
			}
			restoreAttempted = true
			restoreErr = db.WithContext(ctx).Transaction(func(other *gorm.DB) error {
				var locked uuid.UUID
				if err := other.Raw("SELECT id FROM workspace.project WHERE id=? FOR NO KEY UPDATE NOWAIT", project).Row().Scan(&locked); err != nil {
					return err
				}
				return other.Exec("UPDATE workspace.project SET status='active' WHERE id=?", project).Error
			})
		}))
		defer func() { require.NoError(t, callbacks.Remove(restoreProbe)) }()
		worker := &aigateway.Runtime{DB: tx, Provider: runtime.Provider}
		next, err := worker.IndexEvidence(ctx, *job)
		require.NoError(t, err)
		require.True(t, restoreAttempted)
		require.True(t, next.After(time.Now()), "archived projects keep their scheduled sweep")
		require.ErrorContains(t, restoreErr, "55P03", "project restoration waits until index cleanup commits")
		var retained bool
		require.NoError(t, tx.Raw(`SELECT enabled AND generation=? AND budget_id=? AND active_release_id IS NULL AND active_profile=''
 FROM workspace.evidence_semantic_policy WHERE project_id=?`, policy.Generation, policy.BudgetID, project).Row().Scan(&retained))
		require.True(t, retained)
		var vectors int
		require.NoError(t, tx.Raw("SELECT count(*) FROM workspace.evidence_vector_manifest WHERE project_id=?", project).Row().Scan(&vectors))
		require.Zero(t, vectors)
		return nil
	}))
	lifecycleFixtureSQL(t, db, "UPDATE workspace.project SET status='active' WHERE id=?", project)
	for range 2 {
		_, err = runtime.IndexEvidence(ctx, *job)
		require.NoError(t, err)
	}
	require.Equal(t, 2, sends, "restored projects rebuild from the original settled receipts")
	b := agentwire.NewBoundary(db, nil).WithGateway(runtime)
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
	episodeStatus, local := invokeQuery(evidence.Query{Text: "尚无原文的分集描述", Kinds: []string{"episode"}}, "lexical-episode")
	require.Equal(t, http.StatusOK, episodeStatus)
	require.Equal(t, "lexical", local.RetrievalMode)
	require.Equal(t, 2, sends, "episode locators stay inside the project even with a funded embedding policy")
	invoke := func(query, id string) (int, evidence.Result) {
		return invokeQuery(evidence.Query{Text: query, Kinds: []string{"canvas_node"}}, id)
	}
	check := func(query, id string, want bool) {
		t.Helper()
		status, result := invoke(query, id)
		require.Equal(t, 200, status)
		if want {
			require.Len(t, result.Items, 1)
			require.Equal(t, target, result.Items[0].ID)
		} else {
			require.Empty(t, result.Items)
		}
	}
	check("晨渡", "exact", true)
	require.Equal(t, 2, sends)
	check("看不清远岸的那幕", "semantic", true)
	check("看不清远岸的那幕", "semantic", true)
	require.Equal(t, 3, sends)
	check("完全无关", "negative", false)
	var charged int64
	require.NoError(t, db.Raw("SELECT spent FROM ai.budget WHERE id=?", policy.BudgetID).Row().Scan(&charged))
	require.EqualValues(t, 4, charged)
	require.NoError(t, aigateway.ConfigureEvidence(ctx, db, project, actor.ID, charged, true))
	_, err = projectDispatch.ResolveProjectEvidenceEmbeddingPlan(ctx, &agentpb.ProjectEvidenceEmbeddingPlanRequest{
		Identity: projectPlanInput.Identity, DispatchId: uuid.NewString(), IdempotencyKey: "rag/project-query/over-budget",
		ModelKey: model.Name, ModelReleaseId: policy.ReleaseID.String(), Generation: policy.Generation.String(),
		Purpose: "query", Profile: ep.Profile, Text: "授权预算耗尽后拒绝新的项目嵌入",
	})
	require.Error(t, err, "a project policy with no remaining credits must reject a new embedding freeze")
	check("看不清远岸的那幕", "over-budget", false)
	require.Equal(t, 4, sends)
	require.NoError(t, aigateway.ConfigureEvidence(ctx, db, project, actor.ID, 12, true))
	var label evidence.Reference
	require.NoError(t, db.Raw("SELECT kind,id,part,version FROM workspace.current_project_evidence WHERE project_id=? AND id=?", project, target).Scan(&label).Error)
	cases := []aigateway.EvidenceCase{
		{ID: "description", Query: evidence.Query{Text: "看不清远岸的那幕", Kinds: []string{"canvas_node"}}, Expected: []evidence.Reference{label}},
		{ID: "no-answer", Query: evidence.Query{Text: "完全无关", Kinds: []string{"canvas_node"}}, Expected: []evidence.Reference{}},
	}
	trial := uuid.New()
	metrics, err := runtime.EvaluateEvidence(ctx, project, actor.ID, trial, cases)
	require.NoError(t, err)
	require.Equal(t, 2, metrics.Cases)
	require.EqualValues(t, 2, metrics.Charged)
	require.Equal(t, 0.0, *metrics.Lexical.RecallAt6)
	require.Equal(t, 1.0, *metrics.Hybrid.RecallAt6)
	require.Equal(t, 1.0, *metrics.Hybrid.MRR)
	require.Equal(t, 0.0, *metrics.Hybrid.NoAnswerFalsePositiveRate)
	_, err = runtime.EvaluateEvidence(ctx, project, actor.ID, trial, cases)
	require.NoError(t, err)
	require.Equal(t, 6, sends)
	var vectorID uuid.UUID
	require.NoError(t, db.Raw("SELECT vector_id FROM workspace.evidence_vector_manifest WHERE id=? AND project_id=? AND indexed", target, project).Row().Scan(&vectorID))
	queryVec := make([]float32, gd.EmbeddingDimensions)
	queryVec[0] = 1
	hits, err := index.Search(ctx, policy.VectorScope(), []string{"canvas_node"}, queryVec)
	require.NoError(t, err)
	require.Contains(t, hits, vectorID)
	foreignScope := policy.VectorScope()
	foreignScope.ProjectID = uuid.New()
	outside, err := index.Search(ctx, foreignScope, nil, queryVec)
	require.NoError(t, err)
	require.Empty(t, outside)
	lifecycleFixtureSQL(t, db, "UPDATE canvas.node SET is_delete=true WHERE id=?", target)
	stale, err := ep.HybridSearch(db, policy, evidence.Query{Text: "看不清远岸的那幕", Kinds: []string{"canvas_node"}}, hits)
	require.NoError(t, err)
	require.Empty(t, stale.Items, "a live Milvus hit is not enough after withdrawal")
	status, _ := invoke("看不清远岸的那幕", "semantic")
	require.NotEqual(t, 200, status)
	raw, _ := json.Marshal(evidence.Query{Text: "看不清远岸的那幕", Kinds: []string{"canvas_node"}})
	replay, err := b.Store.ReadCall(ctx, run.RootRunID, run.SubmissionID, agent.CallIdentity{TaskID: "rag", CallID: "semantic", CheckpointID: "verified", Attempt: 1, ContractVersion: "v1", InputHash: agent.Hash(raw)})
	require.ErrorIs(t, err, agent.ErrConflict)
	require.Empty(t, replay.Result)
	_, err = runtime.IndexEvidence(ctx, *job)
	require.NoError(t, err)
	var count int
	require.NoError(t, db.Raw("SELECT count(*) FROM workspace.evidence_vector_manifest WHERE project_id=? AND id=?", project, target).Row().Scan(&count))
	require.Zero(t, count)
	deletions := taskruntime.NewStore(db).ForBusiness(vectorID.String())
	cleanup, err := deletions.Claim(ctx, []string{ep.DeleteVectorTask}, "rag-cleanup", time.Minute)
	require.NoError(t, err)
	require.NotNil(t, cleanup)
	handlers := map[string]taskruntime.Handler{}
	runtime.RegisterWorker(handlers)
	for range 2 {
		next, err := handlers[ep.DeleteVectorTask](ctx, *cleanup)
		require.NoError(t, err)
		require.True(t, next.IsZero())
	}
	require.NoError(t, deletions.Complete(ctx, *cleanup))
	remaining, err := index.Search(ctx, policy.VectorScope(), []string{"canvas_node"}, queryVec)
	require.NoError(t, err)
	require.NotContains(t, remaining, vectorID)
	require.NoError(t, aigateway.ConfigureEvidence(ctx, db, project, uuid.Nil, 0, false))
	check("看不清远岸的那幕", "disabled", false)
	require.Equal(t, 6, sends)
	// A fresh policy generation can rebuild unchanged inputs from their settled receipts.
	require.NoError(t, aigateway.ConfigureEvidence(ctx, db, project, actor.ID, 12, true))
	var live ep.Policy
	require.NoError(t, db.Transaction(func(tx *gorm.DB) error { var err error; live, err = ep.ReadPolicy(tx, project); return err }))
	require.Equal(t, policy.BudgetID, live.BudgetID)
	require.NotEqual(t, policy.Generation, live.Generation)
	staleNext, err := runtime.IndexEvidence(ctx, *job)
	require.NoError(t, err)
	require.True(t, staleNext.IsZero(), "a replaced generation completes instead of rescheduling")
	nextJob, err := taskruntime.NewStore(db).ForBusiness(live.Generation.String()).Claim(ctx, []string{ep.IndexTask}, "rag-rebuild", scenarioTimeout)
	require.NoError(t, err)
	require.NotNil(t, nextJob)
	for range 2 {
		_, err = runtime.IndexEvidence(ctx, *nextJob)
		require.NoError(t, err)
	}
	require.Equal(t, 6, sends)
	invalidReply = true
	check("完全无关", "unknown-reply", false)
	check("完全无关", "unknown-reply", false)
	require.Equal(t, 7, sends)
	var unknown int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.request WHERE run_id=? AND state='unknown'", live.BudgetID).Row().Scan(&unknown))
	require.Equal(t, 1, unknown)
	// A new release under the same project model key automatically rebuilds the index.
	invalidReply = false
	replacement := model
	replacement.ID = uuid.New()
	nextRoute := route
	nextRoute.ID, nextRoute.ModelID, nextRoute.Credential = uuid.New(), replacement.ID, uuid.New()
	require.NoError(t, admin.PublishModel(ctx, replacement))
	require.NoError(t, admin.PublishRoute(ctx, nextRoute, []byte("fixture"), "fixture", 8, 300))
	readPolicy := func() ep.Policy {
		t.Helper()
		p, err := ep.ReadPolicy(db, project)
		require.NoError(t, err)
		return p
	}
	switched := readPolicy()
	require.Equal(t, replacement.ID, switched.ReleaseID)
	require.Equal(t, policy.BudgetID, switched.BudgetID)
	require.False(t, switched.QueryReady())
	check("完全无关", "switching", false)
	require.Equal(t, 7, sends)
	for range 2 {
		_, err = runtime.IndexEvidence(ctx, *nextJob)
		require.NoError(t, err)
	}
	require.True(t, readPolicy().QueryReady())
	require.Equal(t, 8, sends)
	require.NoError(t, selectDefault(""))
	require.False(t, readPolicy().QueryReady())
	check("完全无关", "removed-default", false)
	require.NoError(t, selectDefault(replacement.Name))
	lifecycleFixtureSQL(t, db, "UPDATE ai.credential SET state='revoked' WHERE id=?", nextRoute.Credential)
	require.Empty(t, list("text.embed"))
	require.False(t, readPolicy().QueryReady())
	check("完全无关", "withdrawn", false)
	_, err = runtime.IndexEvidence(ctx, *nextJob)
	require.NoError(t, err)
	require.Equal(t, 8, sends)
	nextRoute.ID, nextRoute.Credential = uuid.New(), uuid.New()
	require.NoError(t, admin.PublishRoute(ctx, nextRoute, []byte("fixture"), "fixture", 8, 300))
	require.True(t, readPolicy().QueryReady())
	var title string
	require.NoError(t, db.Raw("SELECT name FROM workspace.project WHERE id=?", project).Row().Scan(&title))
	outageQuery = title[:12]
	beforeOutage := sends
	// The index fails after embedding. Users still receive the current lexical excerpt.
	offline := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }))
	t.Cleanup(offline.Close)
	runtime.Vectors, err = milvus.New(offline.URL, "")
	require.NoError(t, err)
	fallbackStatus, fallback := invokeQuery(evidence.Query{Text: outageQuery, Kinds: []string{"brief"}}, "index-outage")
	require.Equal(t, http.StatusOK, fallbackStatus)
	require.Equal(t, "lexical", fallback.RetrievalMode)
	require.Len(t, fallback.Items, 1)
	require.Equal(t, project, fallback.Items[0].ID)
	require.Equal(t, beforeOutage+1, sends)
	runtime.Vectors = index
	// Model-default edits advanced the project brief revision. Index that new content
	// first so the recovery below replays exactly the same revision and release.
	for range 2 {
		_, err = runtime.IndexEvidence(ctx, *nextJob)
		require.NoError(t, err)
	}
	require.NoError(t, aigateway.RebuildEvidence(ctx, db, project, actor.ID))
	after, err := ep.ReadPolicyStatus(db, project)
	require.NoError(t, err)
	require.NotEqual(t, &live.Generation, after.Generation)
	require.False(t, after.Ready)
	rebuildJob, err := taskruntime.NewStore(db).ForBusiness(after.Generation.String()).Claim(ctx, []string{ep.IndexTask}, "rag-restore", scenarioTimeout)
	require.NoError(t, err)
	require.NotNil(t, rebuildJob)
	before := sends
	for range 2 {
		_, err = runtime.IndexEvidence(ctx, *rebuildJob)
		require.NoError(t, err)
	}
	rebuilt, err := ep.ReadPolicyStatus(db, project)
	require.NoError(t, err)
	require.True(t, rebuilt.Ready)
	require.Equal(t, before, sends)
	require.NoError(t, aigateway.ConfigureEvidence(ctx, db, project, uuid.Nil, 0, false))
}
