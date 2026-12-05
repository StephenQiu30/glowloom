package workspace_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	grpcstatus "google.golang.org/grpc/status"
	"gorm.io/gorm"

	agentgrpc "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/grpc"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// acceptProjectEvidenceIndex exercises the built Agent, Temporal, the Go
// worker and business gRPC, and the two distinct Milvus collections together.
func acceptAgentIndex(t *testing.T, db *gorm.DB, runtime *aigateway.Runtime, p evidencepg.Policy, oldIDs []string, milvusOrigin string, checkLexical func()) {
	t.Helper()
	ctx, wireCtx, client, control := startEvidenceAcceptance(t, db, runtime, milvusOrigin)
	actor := &agentpb.Identity{ActorId: p.ActorID.String(), OrgId: p.OrgID.String(), ScopeId: p.ScopeID.String(), ProjectId: p.ProjectID.String()}
	var canvas uuid.UUID
	require.NoError(t, db.Raw("SELECT id FROM canvas.document WHERE project_id=? ORDER BY id LIMIT 1", p.ProjectID).Row().Scan(&canvas))
	newSource := uuid.New()
	require.NoError(t, db.Exec(`INSERT INTO canvas.node(id,document_id,node_type,title,x,y,config)
	 VALUES(?,?,'text','Agent 索引重建时新建',0,0,'{"text":"只由 Agent 写入的新来源"}')`, newSource, canvas).Error)
	require.NoError(t, aigateway.RebuildEvidence(ctx, db, p.ProjectID, p.ActorID))
	live, err := evidencepg.ReadPolicy(db.WithContext(ctx), p.ProjectID)
	require.NoError(t, err)
	require.Equal(t, evidencepg.WriterAgent, live.IndexWriter)
	require.NotEqual(t, p.Generation, live.Generation)
	require.Equal(t, p.BudgetID, live.BudgetID)
	status, err := control.GetProjectEvidenceIndexContext(wireCtx, &agentpb.ProjectEvidenceIndexContextRequest{Identity: actor})
	require.NoError(t, err)
	require.False(t, status.GetAgentIndexReady(), "an unpublished Agent generation cannot serve")
	checkLexical()

	store := taskruntime.NewStore(db).ForBusiness(live.Generation.String())
	job, err := store.Claim(ctx, []string{"project.evidence_agent_index"}, "agent-rebuild-fixture", time.Minute)
	require.NoError(t, err)
	require.NotNil(t, job)
	lease := &agentpb.ProjectEvidenceIndexLease{Generation: live.Generation.String(), Owner: job.Owner, Epoch: job.Epoch}
	vector := make([]float32, gateway.EmbeddingDimensions)
	vector[0] = 1
	var written []string
	t.Cleanup(func() {
		if len(written) == 0 {
			return
		}
		callCtx, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		require.NoError(t, client.CleanupProjectEvidenceVectors(callCtx, &agentpb.CleanupProjectEvidenceVectorsRequest{VectorIds: written, Scope: &agentpb.ProjectEvidenceVectorScope{
			OrgId: live.OrgID.String(), ProjectId: live.ProjectID.String(), Generation: live.Generation.String(), ModelReleaseId: live.ReleaseID.String(), Profile: evidencepg.Profile,
		}}))
	})
	for range 3 {
		page, err := control.PrepareProjectEvidenceIndexPage(wireCtx, lease)
		require.NoError(t, err)
		require.Len(t, page.GetVectors(), 1)
		row := page.GetVectors()[0]
		written = append(written, row.GetVectorId())
		if row.GetReference().GetId() == newSource.String() {
			require.Empty(t, row.GetValues())
			require.Contains(t, row.GetTextToEmbed(), "只由 Agent 写入的新来源")
			// Model evidence is supplied by this fixture, never by a paid external request.
			requestID := uuid.NewString()
			plan, err := control.ResolveProjectEvidenceEmbeddingPlan(wireCtx, &agentpb.ProjectEvidenceEmbeddingPlanRequest{
				Identity: actor, DispatchId: requestID, IdempotencyKey: requestID, ModelKey: page.GetModelKey(),
				ModelReleaseId: live.ReleaseID.String(), Generation: live.Generation.String(), Profile: evidencepg.Profile,
				Purpose: "document", SourceReference: row.GetReference(), Text: row.GetTextToEmbed(), IndexLease: lease,
			})
			require.NoError(t, err)
			require.Len(t, plan.GetCandidates(), 1)
			route := plan.GetCandidates()[0]
			outcome, err := control.SettleProjectEvidenceEmbedding(wireCtx, &agentpb.ProjectEvidenceEmbeddingSettleRequest{
				Identity: actor, DispatchId: requestID, FreezeId: plan.GetFreezeId(), AttemptId: plan.GetProjectAttemptId(),
				Status: "succeeded", ChannelId: route.GetChannelId(), CredentialVersion: route.GetCredentialVersion(),
				PurchaseRevision: route.GetPurchaseRevision(), ProviderRequestId: uuid.NewString(), Vector: vector,
				Usage: &agentpb.GatewayNormalizedUsage{InputTokens: 22, TotalTokens: 22, Source: "provider_usage"},
			})
			require.NoError(t, err)
			require.Equal(t, "settled", outcome.GetSettlementStatus())
		} else {
			require.Len(t, row.GetValues(), gateway.EmbeddingDimensions, "rebuild reuses the exact settled receipt")
		}
		outcome, err := client.RunProjectEvidenceIndexPage(ctx, lease)
		require.NoError(t, err)
		require.EqualValues(t, 1, outcome.GetAccepted())
		require.NoError(t, store.Reschedule(ctx, *job, time.Now()))
		job, err = store.Claim(ctx, []string{"project.evidence_agent_index"}, "agent-rebuild-fixture", time.Minute)
		require.NoError(t, err)
		require.NotNil(t, job)
		lease.Epoch = job.Epoch
	}
	end, err := client.RunProjectEvidenceIndexPage(ctx, lease)
	require.NoError(t, err)
	require.Zero(t, end.GetAccepted())
	require.True(t, end.GetKeepPolling(), "published Agent generation must still look for new versions")
	status, err = control.GetProjectEvidenceIndexContext(wireCtx, &agentpb.ProjectEvidenceIndexContextRequest{Identity: actor})
	require.NoError(t, err)
	require.True(t, status.GetAgentIndexReady())
	require.Equal(t, live.Generation.String(), status.GetGeneration())
	ids := indexMilvusCandidates(ctx, t, milvusOrigin, live, vector)
	require.ElementsMatch(t, written, ids)
	for _, id := range ids {
		require.NotContains(t, oldIDs, id)
	}
	candidates := &agentpb.ValidateProjectEvidenceCandidatesRequest{Identity: actor, Generation: live.Generation.String(), ModelReleaseId: live.ReleaseID.String(), Profile: evidencepg.Profile, VectorIds: ids}
	accepted, err := control.ValidateProjectEvidenceCandidates(wireCtx, candidates)
	require.NoError(t, err)
	require.Len(t, accepted.GetCandidates(), 3)
	var sourceIDs []string
	for _, candidate := range accepted.GetCandidates() {
		sourceIDs = append(sourceIDs, candidate.GetReference().GetId())
	}
	require.Contains(t, sourceIDs, newSource.String())
	indexStatus, err := evidencepg.ReadPolicyStatus(db, p.ProjectID)
	require.NoError(t, err)
	require.EqualValues(t, 3, indexStatus.Spent, "only the new source is charged during rebuild")
	checkLexical()

	require.NoError(t, aigateway.RollbackEvidenceToLexical(ctx, db, p.ProjectID, p.ActorID))
	back, err := evidencepg.ReadPolicy(db.WithContext(ctx), p.ProjectID)
	require.NoError(t, err)
	require.Equal(t, evidencepg.WriterLexical, back.IndexWriter)
	require.NotEqual(t, live.Generation, back.Generation)
	status, err = control.GetProjectEvidenceIndexContext(wireCtx, &agentpb.ProjectEvidenceIndexContextRequest{Identity: actor})
	require.NoError(t, err)
	require.False(t, status.GetAgentIndexReady())
	_, err = control.ValidateProjectEvidenceCandidates(wireCtx, candidates)
	require.Equal(t, codes.FailedPrecondition, grpcstatus.Code(err))
	_, err = control.CommitProjectEvidenceIndexPage(wireCtx, &agentpb.CommitProjectEvidenceIndexPageRequest{Lease: lease, VectorIds: ids[:1]})
	require.Equal(t, codes.PermissionDenied, grpcstatus.Code(err))
	_, err = control.PrepareProjectEvidenceIndexPage(wireCtx, lease)
	require.Equal(t, codes.PermissionDenied, grpcstatus.Code(err))
	checkLexical()
	require.Error(t, aigateway.ResumeEvidenceIndex(ctx, db, p.ProjectID, uuid.New()))
	stillLexical, err := evidencepg.ReadPolicy(db, p.ProjectID)
	require.NoError(t, err)
	require.Equal(t, back.Generation, stillLexical.Generation, "a denied resume cannot change the generation")
	require.NoError(t, aigateway.ResumeEvidenceIndex(ctx, db, p.ProjectID, p.ActorID))
	resumed, err := evidencepg.ReadPolicy(db, p.ProjectID)
	require.NoError(t, err)
	require.Equal(t, evidencepg.WriterAgent, resumed.IndexWriter)
	require.NotEqual(t, back.Generation, resumed.Generation)
	require.False(t, resumed.QueryReady(), "resume must not revive the old read pointer")
	require.NoError(t, aigateway.ResumeEvidenceIndex(ctx, db, p.ProjectID, p.ActorID))
	repeated, err := evidencepg.ReadPolicy(db, p.ProjectID)
	require.NoError(t, err)
	require.Equal(t, resumed.Generation, repeated.Generation)
}

func startEvidenceAcceptance(t *testing.T, db *gorm.DB, runtime *aigateway.Runtime, milvusOrigin string) (context.Context, context.Context, *runtimeclient.RuntimeClient, agentpb.AgentBusinessClient) {
	t.Helper()
	dsn := os.Getenv("GLOWLOOM_TEST_RAG_AGENT_DB_DSN")
	temporal := os.Getenv("GLOWLOOM_TEST_TEMPORAL_ADDRESS")
	entry := os.Getenv("GLOWLOOM_TEST_AGENT_ENTRYPOINT")
	if dsn == "" || temporal == "" || entry == "" {
		t.Skip("requires an isolated Agent DB, Temporal, and the built production Agent entrypoint")
	}
	admin, err := url.Parse(os.Getenv("GLOWLOOM_TEST_WORKSPACE_DB_DSN"))
	require.NoError(t, err)
	agent, err := url.Parse(dsn)
	require.NoError(t, err)
	require.True(t, admin.Hostname() == "127.0.0.1" && admin.Host == agent.Host && admin.Path == agent.Path && agent.User.Username() == "glowloom_agent", "test DSNs must use the same loopback database with a restricted Agent role")
	require.True(t, strings.HasPrefix(admin.Path, "/glowloom_rag_accept_") || admin.Path == "/glowloom_studio_inputs_test", "an isolated acceptance database is required")
	temporalHost, _, err := net.SplitHostPort(temporal)
	require.NoError(t, err)
	require.Equal(t, "127.0.0.1", temporalHost, "acceptance Temporal must be local")
	require.True(t, filepath.IsAbs(entry), "Agent entrypoint must be absolute")
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	t.Cleanup(cancel)
	provisionEvidenceCollection(ctx, t, milvusOrigin)

	businessToken, serviceToken := uuid.NewString()+uuid.NewString(), uuid.NewString()+uuid.NewString()
	boundary := agentwire.NewBoundary(db, nil)
	business := agentgrpc.NewServer(boundary.Store, businessToken, agentgrpc.WithDispatchControlPlane(runtime.DispatchControlPlane()))
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(business.Stop)
	go func() { _ = business.Serve(listener) }()
	client, err := startIndexAgent(t, dsn, temporal, entry, milvusOrigin, listener.Addr().String(), businessToken, serviceToken)
	require.NoError(t, err)

	conn, err := grpc.NewClient(listener.Addr().String(), grpc.WithTransportCredentials(insecure.NewCredentials()))
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close() })
	control := agentpb.NewAgentBusinessClient(conn)
	wireCtx := metadata.NewOutgoingContext(ctx, metadata.Pairs("authorization", "Bearer "+businessToken, "x-agent-audience", "agent-business"))
	return ctx, wireCtx, client, control
}

func indexMilvusCandidates(ctx context.Context, t *testing.T, origin string, p evidencepg.Policy, vector []float32) []string {
	t.Helper()
	filter := fmt.Sprintf(`org_id == %q && project_id == %q && generation == %q && release_id == %q && profile == %q`, p.OrgID.String(), p.ProjectID.String(), p.Generation.String(), p.ReleaseID.String(), evidencepg.Profile)
	body, err := json.Marshal(map[string]any{"collectionName": "agent_project_evidence", "data": [][]float32{vector}, "filter": filter, "limit": 6})
	require.NoError(t, err)
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, origin+"/v2/vectordb/entities/search", bytes.NewReader(body))
	require.NoError(t, err)
	request.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(request)
	require.NoError(t, err)
	defer func() { _ = response.Body.Close() }()
	require.Equal(t, http.StatusOK, response.StatusCode)
	var payload struct {
		Code *int `json:"code"`
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	require.NoError(t, json.NewDecoder(response.Body).Decode(&payload))
	require.NotNil(t, payload.Code)
	require.Zero(t, *payload.Code)
	ids := make([]string, 0, len(payload.Data))
	for _, row := range payload.Data {
		ids = append(ids, row.ID)
	}
	return ids
}

func startIndexAgent(t *testing.T, dsn, temporal, entry, milvusOrigin, businessAddr, businessToken, serviceToken string) (*runtimeclient.RuntimeClient, error) {
	t.Helper()
	addr := func() string {
		listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
		require.NoError(t, err)
		address := listener.Addr().String()
		require.NoError(t, listener.Close())
		return address
	}
	httpAddr, grpcAddr := addr(), addr()
	procCtx, cancelProcess := context.WithTimeout(context.WithoutCancel(t.Context()), 2*time.Minute)
	t.Cleanup(cancelProcess)
	cmd := exec.CommandContext(procCtx, "node", "--enable-source-maps", entry)
	cmd.Dir = filepath.Clean(filepath.Join(filepath.Dir(entry), "..", ".."))
	cmd.Env = []string{
		"PATH=" + os.Getenv("PATH"), "HOME=" + t.TempDir(), "NODE_ENV=test", "GLOWLOOM_LOG_LEVEL=error",
		"GLOWLOOM_AGENT_HTTP_ADDR=" + httpAddr, "GLOWLOOM_AGENT_GRPC_ADDR=" + grpcAddr,
		"GLOWLOOM_AGENT_DB_DSN=" + dsn, "GLOWLOOM_AGENT_BUSINESS_ORIGIN=http://127.0.0.1:1",
		"GLOWLOOM_AGENT_BUSINESS_GRPC_ADDR=" + businessAddr, "GLOWLOOM_AGENT_MILVUS_ORIGIN=" + milvusOrigin,
		"GLOWLOOM_AGENT_TEMPORAL_ADDRESS=" + temporal, "GLOWLOOM_AGENT_TEMPORAL_TASK_QUEUE=rag-acceptance-" + uuid.NewString(),
		"GLOWLOOM_AGENT_SERVICE_TOKEN=" + serviceToken, "GLOWLOOM_AGENT_BUSINESS_TOKEN=" + businessToken,
	}
	logs, err := os.Create(filepath.Join(t.TempDir(), "agent.log"))
	require.NoError(t, err)
	defer func() { _ = logs.Close() }()
	cmd.Stdout, cmd.Stderr = logs, logs
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	t.Cleanup(func() {
		_ = cmd.Process.Signal(syscall.SIGTERM)
		select {
		case err := <-done:
			if err != nil {
				t.Errorf("isolated Agent did not exit cleanly: %v", err)
			}
		case <-time.After(5 * time.Second):
			cancelProcess()
			err := <-done
			t.Errorf("isolated Agent timed out while shutting down: %v", err)
		}
		if t.Failed() {
			data, _ := os.ReadFile(logs.Name())
			safe := string(data)
			for _, secret := range []string{dsn, businessToken, serviceToken} {
				safe = strings.ReplaceAll(safe, secret, "[redacted]")
			}
			t.Logf("isolated Agent: %s", safe)
		}
	})
	probe := &http.Client{Timeout: 500 * time.Millisecond}
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	timeout, stop := context.WithTimeout(t.Context(), 15*time.Second)
	defer stop()
	for {
		select {
		case err := <-done:
			done <- err
			if err != nil {
				return nil, fmt.Errorf("built Agent exited before readiness: %w", err)
			}
			return nil, errors.New("built Agent exited before readiness")
		case <-timeout.Done():
			return nil, errors.New("built Agent did not become ready")
		case <-ticker.C:
			req, err := http.NewRequestWithContext(timeout, http.MethodGet, "http://"+httpAddr+"/readyz", nil)
			require.NoError(t, err)
			response, err := probe.Do(req)
			if err == nil {
				_ = response.Body.Close()
				if response.StatusCode == http.StatusOK {
					return runtimeclient.New("grpc://"+grpcAddr, serviceToken)
				}
			}
		}
	}
}
