package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

// The proposal originates in the user's actual sentence; the client never
// supplies a fabricated source run. Both tabs share the same public API.
func TestPersonalPreferenceRevisionAcrossConversationAndPanel(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	const goal = "以后输出分镜都先用表格列出景别和时长，记住这个习惯"
	const preference = "先用表格列出景别和时长"
	const key = "分镜格式"
	const global = "全局竖幅清单"
	const replacement = "仅本项目横幅列表"
	var saveCalls, followCalls atomic.Int32
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	boundary := agentwire.NewBoundary(db, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var model modelInput
		if err := json.Unmarshal(raw, &model); err != nil {
			return domain.CallResult{}, err
		}
		s := string(raw)
		var remember bool
		for _, opt := range model.Tools {
			if opt.Name == "remember_user_preference" {
				remember = true
			}
			if opt.Name == "forget_user_preference" {
				return domain.CallResult{}, fmt.Errorf("unexpected delete authority")
			}
		}
		if remember {
			if !strings.Contains(s, goal) {
				return domain.CallResult{}, fmt.Errorf("preference tool without the creator's instruction")
			}
			n := saveCalls.Add(1)
			if n == 1 {
				return completed(`{"output":"","usage":{"input_tokens":3,"output_tokens":1},"stop_reason":"tool_use","tool_calls":[{"id":"personal","name":"remember_user_preference","arguments":{"scope":"project","pref_key":"分镜格式","pref_value":"先用表格列出景别和时长"}}],"model_key":"boundary-fixture"}`, 0), nil
			}
		} else {
			n := followCalls.Add(1)
			if n > 2 {
				return domain.CallResult{}, fmt.Errorf("extra turn")
			}
			wanted, forbidden := replacement, global
			if n == 2 {
				wanted, forbidden = global, replacement
			}
			if !strings.Contains(s, wanted) || strings.Contains(s, forbidden) || strings.Contains(s, preference) {
				return domain.CallResult{}, fmt.Errorf("personal context %d included unexpected versions: project=%t global=%t saved=%t", n, strings.Contains(s, replacement), strings.Contains(s, global), strings.Contains(s, preference))
			}
		}
		return completed(`{"output":"偏好核对完成","usage":{"input_tokens":4,"output_tokens":1},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
	})
	client, runs, session := openPublicApproval(t, env, actor, scope, boundary)
	base := strings.Split(runs, "/sessions/")[0]
	prefs := base + "/memory/preferences"
	const expected = "?expected_updated_at="
	read := func() agenthttp.AgentMemoryPreferencesResponse {
		var out agenthttp.AgentMemoryPreferencesResponse
		decode(t, requestJSON(t, client, "GET", prefs, nil, nil, 200), &out)
		return out
	}
	turn := func(revision int64, text string) runtimeclient.RunSnapshot {
		body := gin.H{"request_id": uuid.NewString(), "expected_execution_revision": revision, "input": boundaryDraft(text), "budget_micros": 1000000, "manifest": gin.H{"model_key": "boundary-fixture"}}
		var run runtimeclient.AcceptedRun
		decode(t, requestJSON(t, client, "POST", runs, body, nil, 202), &run)
		return waitState(t, client, runs+"/"+run.RootRunId, "completed")
	}
	require.NotEmpty(t, session.Id)
	requestJSON(t, client, "PUT", prefs, gin.H{"scope": "actor", "pref_key": key, "pref_value": global, "create_only": true}, nil, 200)
	first := turn(0, goal)
	require.EqualValues(t, 2, saveCalls.Load())
	list := read()
	require.Len(t, list.ActorPreferences, 1)
	require.Len(t, list.ProjectPreferences, 1)
	before := list.ProjectPreferences[0]
	require.Equal(t, preference, before.PrefValue)
	require.Equal(t, first.RootRunId, before.SourceRunID)
	require.Contains(t, fmt.Sprint(first.Events), "memory_updates")
	require.Contains(t, fmt.Sprint(first.Events), before.UpdatedAt)
	var refreshed runtimeclient.RunSnapshot
	decode(t, requestJSON(t, client, "GET", runs+"/"+first.RootRunId, nil, nil, 200), &refreshed)
	require.Contains(t, fmt.Sprint(refreshed.Events), before.ID)
	edit := gin.H{"scope": "project", "pref_key": key, "pref_value": replacement, "expected_id": before.ID, "expected_updated_at": before.UpdatedAt}
	requestJSON(t, client, "PUT", prefs, edit, nil, 200)
	current := read().ProjectPreferences[0]
	require.Equal(t, before.ID, current.ID)
	require.NotEqual(t, before.UpdatedAt, current.UpdatedAt)
	edit["pref_value"] = "失效编辑"
	requestJSON(t, client, "PUT", prefs, edit, nil, 409)
	requestJSON(t, client, "DELETE", prefs+"/"+before.ID+expected+url.QueryEscape(before.UpdatedAt), nil, nil, 409)
	requestJSON(t, client, "DELETE", prefs+"/"+before.ID+expected+"bad", nil, nil, 422)
	require.Equal(t, current, read().ProjectPreferences[0])
	second := turn(first.State.ExecutionRevision, "请介绍景别的常见分类。")
	requestJSON(t, client, "DELETE", prefs+"/"+current.ID+expected+url.QueryEscape(current.UpdatedAt), nil, nil, 200)
	third := turn(second.State.ExecutionRevision, "请介绍运镜的常见分类。")
	require.EqualValues(t, 3, third.State.ExecutionRevision)
	require.EqualValues(t, 2, followCalls.Load())
	after := read()
	require.Empty(t, after.ProjectPreferences)
	require.Equal(t, list.ActorPreferences, after.ActorPreferences)
}
