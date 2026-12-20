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

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

func TestPublicClarificationIsScopedAndResumesOnce(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	t.Setenv("GLOWLOOM_AGENT_RECOVERY_POLL_MS", "500")
	var calls atomic.Int32
	b := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		calls.Add(1)
		if !strings.Contains(string(raw), "书房的月光") {
			return domain.CallResult{}, fmt.Errorf("missing answer")
		}
		return completed(`{"output":"我望着月光走进书房。","usage":{"input_tokens":7,"output_tokens":3},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
	})
	client, runs, _ := openPublicApproval(t, env, actor, scope, b)
	create := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "input": boundaryDraft("帮我改写"), "manifest": map[string]any{"model_key": "boundary-fixture", "max_tokens": 256, "max_micros": 10}, "budget_micros": 1000000}
	var run runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, http.MethodPost, runs, create, nil, http.StatusAccepted), &run)
	path := runs + "/" + run.RootRunId
	deadline := time.Now().Add(8 * time.Second)
	for {
		snapshot := readSnapshot(t, client, path)
		if len(snapshot.Events) > 0 && snapshot.Events[len(snapshot.Events)-1].EventType == "interaction.requested" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("clarification was not persisted, state=%+v", snapshot.State)
		}
		time.Sleep(40 * time.Millisecond)
	}
	url := path + "/interaction"
	var question runtimeclient.RunInteraction
	decode(t, requestJSON(t, client, http.MethodGet, url, nil, nil, http.StatusOK), &question)
	require.Equal(t, "clarification", question.Kind)
	require.ElementsMatch(t, []string{"provide_input", "cancel"}, question.Actions)
	require.Zero(t, calls.Load())
	answer := runtimeclient.InteractionAnswer{InteractionID: uuid.MustParse(question.ID), DecisionID: uuid.New(), Action: "approve"}
	requestJSON(t, client, http.MethodPost, url, answer, nil, http.StatusBadRequest)
	answer.Action = "provide_input"
	answer.Answer = "改写书房的月光，使用第一人称"
	first := requestJSON(t, client, http.MethodPost, url, answer, nil, http.StatusOK)
	require.JSONEq(t, string(first), string(requestJSON(t, client, http.MethodPost, url, answer, nil, http.StatusOK)))
	answer.Answer = "另一条指令"
	requestJSON(t, client, http.MethodPost, url, answer, nil, http.StatusConflict)
	waitState(t, client, path, "completed")
	require.EqualValues(t, 1, calls.Load())
	var recorded runtimeclient.RunInteraction
	decode(t, requestJSON(t, client, http.MethodGet, url, nil, nil, http.StatusOK), &recorded)
	require.Equal(t, "resolved", recorded.Status)
	require.Empty(t, recorded.Actions)
	require.Equal(t, answer.DecisionID.String(), recorded.DecisionID)
	var orders int64
	require.NoError(t, env.db.Raw(`SELECT count(*) FROM agent_business.control_decision WHERE root_run_id=?`, run.RootRunId).Scan(&orders).Error)
	require.Zero(t, orders)
}
