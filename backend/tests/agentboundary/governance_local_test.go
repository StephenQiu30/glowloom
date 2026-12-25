package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

// TestLocalGovernanceThroughPublicRouter checks the HTTP proxy as well as the
// gRPC control path against one real Agent database. No inference is required.
func TestLocalGovernanceThroughPublicRouter(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	actor.PlatformRole = "platform_admin"
	t.Setenv("GLOWLOOM_AGENT_HTTP_ORIGIN", "")
	var calls atomic.Int32
	b := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, _ domain.Scope, _ uuid.UUID, _ json.RawMessage, _ int64) (domain.CallResult, error) {
		calls.Add(1)
		return domain.CallResult{}, fmt.Errorf("a clarification or evaluation called the model")
	})
	client, runs, session := openPublicApproval(t, env, actor, scope, b)
	base := strings.Split(runs, "/api/projects/")[0] + "/api/platform/agent-governance/"
	get := func(path string) []byte {
		t.Helper()
		return requestJSON(t, client, http.MethodGet, base+path, nil, nil, 200)
	}
	post := func(path string, data any) []byte {
		t.Helper()
		return requestJSON(t, client, http.MethodPost, base+path, data, nil, 201)
	}
	var graders agenthttp.ListRegisteredGradersResult
	decode(t, get("evals/graders"), &graders)
	var registered []string
	for _, grader := range graders.Items {
		registered = append(registered, grader.ID)
	}
	require.Subset(t, registered, []string{"citation.fabrication_guard", "hitl.gate_compliance", "tooling.policy_compliance", "subject.occurrence_accuracy", "scene.source_coverage", "llm.rubric_judge"})
	require.Contains(t, string(get("memory/overview")), "activeSummaries")
	get("hitl/effective-policy?projectId=" + scope.ProjectID.String())
	var dataset agenthttp.EvalDatasetView
	decode(t, post("evals/datasets", map[string]any{"slug": "qa-" + uuid.NewString(), "name": "核对引用", "domain": "e2e"}), &dataset)
	require.True(t, dataset.Active)

	create := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "input": boundaryDraft("帮我改写"), "manifest": map[string]any{"model_key": "boundary-fixture", "max_tokens": 256, "max_micros": 10}, "budget_micros": 1000000}
	var run runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, http.MethodPost, runs, create, nil, 202), &run)
	path := runs + "/" + run.RootRunId
	deadline := time.Now().Add(8 * time.Second)
	for {
		s := readSnapshot(t, client, path)
		if len(s.Events) > 0 && s.Events[len(s.Events)-1].EventType == "interaction.requested" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("missing clarification")
		}
		time.Sleep(50 * time.Millisecond)
	}
	var pending agenthttp.ListHitlInterruptsResult
	decode(t, get("hitl/interrupts?status=pending&runId="+run.RootRunId), &pending)
	require.Len(t, pending.Items, 1)
	require.Empty(t, pending.Items[0].Summary)
	require.Empty(t, pending.Items[0].AllowedActions)
	require.Equal(t, session.Id, pending.Items[0].SessionID)
	decision := runtimeclient.InteractionAnswer{InteractionID: uuid.MustParse(pending.Items[0].ID), DecisionID: uuid.New(), Action: "cancel"}
	capture := "evals/capture-run/" + run.RootRunId + "?projectId=" + scope.ProjectID.String()
	target := map[string]string{"datasetId": dataset.ID}
	requestJSON(t, client, http.MethodPost, base+capture, target, nil, http.StatusNotFound)
	requestJSON(t, client, http.MethodPost, path+"/interaction", decision, nil, http.StatusOK)
	waitState(t, client, path, "cancelled")
	var sample agenthttp.EvalCaseView
	raw := post(capture, target)
	require.JSONEq(t, string(raw), string(post(capture, target)))
	for _, private := range []string{session.Id, run.RootRunId, actor.ID.String(), "帮我改写"} {
		require.NotContains(t, string(raw), private)
	}
	decode(t, raw, &sample)
	require.False(t, sample.Active)
	require.Equal(t, "captured_from_run", sample.SourceType)
	requestJSON(t, client, http.MethodPatch, base+"evals/cases/"+sample.ID, map[string]bool{"active": true}, nil, 409)
	post("evals/cases", map[string]any{"datasetId": dataset.ID, "title": "审核后重建", "input": map[string]any{"replyText": "段落 [E1]", "allowedCitations": []string{"E1"}}})
	var suite agenthttp.EvalSuiteView
	decode(t, post("evals/suites", map[string]any{"slug": "qa-" + uuid.NewString(), "name": "引文", "datasetId": dataset.ID, "graders": []map[string]string{{"id": "citation.fabrication_guard"}}, "thresholds": map[string]int{"pass_rate": 1}}), &suite)
	var result agenthttp.EvalRunView
	decode(t, post("evals/suites/"+suite.ID+"/run", map[string]string{"triggerSource": "admin_manual"}), &result)
	require.Equal(t, "passed", result.Status)
	var detail agenthttp.EvalRunDetail
	decode(t, get("evals/runs/"+result.ID), &detail)
	require.Len(t, detail.Results, 1)
	require.NotEqual(t, sample.ID, detail.Results[0].CaseID)
	require.Equal(t, float64(1), detail.Results[0].Scores["citation.fabrication_guard"])
	require.JSONEq(t, `{"deleted":false}`, string(requestJSON(t, client, http.MethodDelete, base+"evals/datasets/"+dataset.ID, nil, nil, 200)))
	require.Zero(t, calls.Load())
}
