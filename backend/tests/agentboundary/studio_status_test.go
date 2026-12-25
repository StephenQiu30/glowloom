package agentboundary_test

import (
	"context"
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

func TestStudioProgressIsReadOnlyAcrossSessions(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	var reads atomic.Int32
	b := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		for _, tool := range in.Tools {
			name := strings.TrimPrefix(tool.Name, "glowloom_")
			if name != "operation_task" && name != "studio_status" && name != "skill_activate" && name != "skill_read" {
				t.Errorf("unexpected capability %s", name)
			}
		}
		for _, m := range in.Messages {
			if m.Role == "user" && strings.Contains(string(m.Content), "当前授权范围的近期制作快照") {
				reads.Add(1)
			}
		}
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: json.RawMessage(`{"output":"已查阅制作进度","model_key":"boundary-fixture","stop_reason":"stop","usage":{"input_tokens":5,"output_tokens":2}}`)}, nil
	})
	client, base, _ := servePublicApproval(t, env, actor, scope, b)
	for range 2 {
		runs, _ := newApprovalSession(t, client, base, scope)
		var accepted runtimeclient.AcceptedRun
		decode(t, requestJSON(t, client, "POST", runs, map[string]any{"request_id": uuid.NewString(), "input": boundaryDraft("我们上次做到哪里了？"), "expected_execution_revision": 0, "manifest": map[string]any{"model_key": "boundary-fixture"}, "budget_micros": 1000000}, nil, 202), &accepted)
		snap := waitState(t, client, runs+"/"+accepted.RootRunId, "completed")
		var found bool
		for _, event := range snap.Events {
			if event.EventType == "context.usage" {
				found = true
			}
		}
		require.True(t, found)
	}
	require.Equal(t, int32(2), reads.Load())
}

func TestNaturalStudioGoalReceivesBuiltInTools(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	var checked atomic.Bool
	b := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		names := map[string]bool{}
		for _, tool := range in.Tools {
			names[strings.TrimPrefix(tool.Name, "glowloom_")] = true
		}
		for _, key := range []string{"web_search", "web_fetch", "studio_status", "delegate", "search_project_evidence", "read_project_evidence"} {
			if !names[key] {
				t.Errorf("missing built-in %s among %v", key, names)
			}
		}
		checked.Store(true)
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: json.RawMessage(`{"output":"服饰建议","model_key":"boundary-fixture","stop_reason":"stop","usage":{"input_tokens":5,"output_tokens":2}}`)}, nil
	}).WithPublicSearch("fixture-no-outbound", scope.ScopeID.String())
	client, runs, _ := openPublicApproval(t, env, actor, scope, b)
	var accepted runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, "POST", runs, map[string]any{"request_id": uuid.NewString(), "input": boundaryDraft("民国上海的女主角穿什么合适？"), "expected_execution_revision": 0, "manifest": map[string]any{"model_key": "boundary-fixture"}, "budget_micros": 1000000}, nil, 202), &accepted)
	waitState(t, client, runs+"/"+accepted.RootRunId, "completed")
	require.True(t, checked.Load())
}
