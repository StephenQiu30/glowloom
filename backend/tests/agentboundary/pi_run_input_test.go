package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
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

func piDraft(text string, revision int) map[string]any {
	return map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": revision,
		"input": boundaryDraft(text), "manifest": map[string]any{"model_key": "boundary-fixture", "max_tokens": 512, "max_micros": 10}, "budget_micros": 1000000}
}

func piReply(text string) domain.CallResult {
	return completed(fmt.Sprintf(`{"output":%q,"usage":{"input_tokens":7,"output_tokens":3},"stop_reason":"stop","model_key":"boundary-fixture"}`, text), 0)
}

func TestPiInputsAreScopedIdempotentAndRestored(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	entered, release := make(chan struct{}), make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	var calls atomic.Int32
	var captured [4]string
	var mu sync.Mutex
	b := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(ctx context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		i := calls.Add(1)
		if i > 4 {
			return domain.CallResult{}, fmt.Errorf("unexpected extra dispatch")
		}
		var req struct {
			Messages json.RawMessage `json:"messages"`
		}
		if err := json.Unmarshal(raw, &req); err != nil {
			return domain.CallResult{}, err
		}
		mu.Lock()
		captured[i-1] = string(req.Messages)
		mu.Unlock()
		if i == 1 {
			close(entered)
			select {
			case <-release:
			case <-ctx.Done():
				return domain.CallResult{}, ctx.Err()
			}
		}
		return piReply([]string{"第一版有四镜", "夜景只有两镜", "远处汽笛响起", "承接最后一镜"}[i-1]), nil
	})
	client, runs, sess := openPublicApproval(t, env, actor, scope, b)
	var run runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, http.MethodPost, runs, piDraft("写一组港口的四镜文字分镜，只用文字回答", 0), nil, 202), &run)
	path := runs + "/" + run.RootRunId
	select {
	case <-entered:
	case <-time.After(10 * time.Second):
		t.Fatal("first dispatch not received")
	}
	var attempt uuid.UUID
	for _, event := range readSnapshot(t, client, path).Events {
		if event.EventType == "run.input.opened" {
			attempt = uuid.MustParse(event.Payload["attempt"].(string))
		}
	}
	require.NotEqual(t, uuid.Nil, attempt)
	url := path + "/inputs"
	in := runtimeclient.RunInput{Attempt: attempt, RequestID: uuid.New(), Mode: "follow_up", Content: "再补充汽笛音效"}
	requestJSON(t, client, http.MethodPost, strings.Replace(url, sess.Id, uuid.NewString(), 1), in, nil, 404)
	bad := in
	bad.Attempt = uuid.New()
	requestJSON(t, client, http.MethodPost, url, bad, nil, 409)
	bad = in
	bad.Mode = "approve"
	requestJSON(t, client, http.MethodPost, url, bad, nil, 422)
	first := requestJSON(t, client, http.MethodPost, url, in, nil, 202)
	require.JSONEq(t, string(first), string(requestJSON(t, client, http.MethodPost, url, in, nil, 202)))
	bad = in
	bad.Content = "重复 ID 不同正文"
	requestJSON(t, client, http.MethodPost, url, bad, nil, 409)
	correction := runtimeclient.RunInput{Attempt: attempt, RequestID: uuid.New(), Mode: "steer", Content: "改成两镜夜景"}
	requestJSON(t, client, http.MethodPost, url, correction, nil, 202)
	dropped := runtimeclient.RunInput{Attempt: attempt, RequestID: uuid.New(), Mode: "steer", Content: "已撤回的第三镜"}
	requestJSON(t, client, http.MethodPost, url, dropped, nil, 202)
	withdraw := url + "/withdraw"
	target := map[string]any{"attempt": attempt, "request_id": dropped.RequestID}
	requestJSON(t, client, http.MethodPost, strings.Replace(withdraw, sess.Id, uuid.NewString(), 1), target, nil, 404)
	requestJSON(t, client, http.MethodPost, withdraw, map[string]any{"request_id": dropped.RequestID}, nil, 422)
	requestJSON(t, client, http.MethodPost, withdraw, map[string]any{"attempt": uuid.New(), "request_id": dropped.RequestID}, nil, 409)
	receipt := requestJSON(t, client, http.MethodPost, withdraw, target, nil, 200)
	require.Contains(t, string(receipt), `"withdrawn":true`)
	require.JSONEq(t, string(receipt), string(requestJSON(t, client, http.MethodPost, withdraw, target, nil, 200)))
	requestJSON(t, client, http.MethodPost, url, dropped, nil, 202)
	unblock()
	final := waitState(t, client, path, "completed")
	require.EqualValues(t, 3, calls.Load())
	mu.Lock()
	require.Contains(t, captured[1], correction.Content)
	require.NotContains(t, captured[1], in.Content)
	require.Contains(t, captured[2], in.Content)
	mu.Unlock()
	count := map[string]int{}
	for _, event := range final.Events {
		count[event.EventType]++
	}
	require.Equal(t, 3, count["run.input.queued"])
	require.Equal(t, 1, count["run.input.withdrawn"])
	require.Equal(t, 2, count["run.input.claimed"])
	require.Equal(t, 2, count["run.input.included"])
	require.Equal(t, 1, count["run.input.closed"])
	require.JSONEq(t, string(receipt), string(requestJSON(t, client, http.MethodPost, withdraw, target, nil, 200)))
	requestJSON(t, client, http.MethodPost, withdraw, map[string]any{"attempt": attempt, "request_id": in.RequestID}, nil, 409)
	require.JSONEq(t, string(first), string(requestJSON(t, client, http.MethodPost, url, in, nil, 202)))
	bad.RequestID = uuid.New()
	requestJSON(t, client, http.MethodPost, url, bad, nil, 409)
	var controls int64
	require.NoError(t, env.db.Raw(`SELECT count(*) FROM agent_business.control_decision WHERE root_run_id=?`, run.RootRunId).Scan(&controls).Error)
	require.Zero(t, controls)
	var next runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, http.MethodPost, runs, piDraft("承接上文写一句结尾", 1), nil, 202), &next)
	waitState(t, client, runs+"/"+next.RootRunId, "completed")
	mu.Lock()
	defer mu.Unlock()
	require.EqualValues(t, 4, calls.Load())
	for _, messages := range captured {
		require.NotContains(t, messages, dropped.Content)
	}
	for _, expected := range []string{"第一版有四镜", correction.Content, "夜景只有两镜", in.Content, "远处汽笛响起"} {
		require.Contains(t, captured[3], expected)
	}
}
