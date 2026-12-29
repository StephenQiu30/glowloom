package agentboundary_test

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

// Exercise both public HTTP hops. A quote can survive the generated client
// while silently losing its nested position on the way to the runtime.
func TestHistoricalShotThroughPublicRun(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	const board = "| 镜号 | 时长 | 画面 |\n|---|---|---|\n|01|2s|海岸|\n|02|3s|灯塔亮起|"
	var mu sync.Mutex
	var prompts []string
	boundary := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		mu.Lock()
		defer mu.Unlock()
		prompts = append(prompts, string(raw))
		if len(prompts) == 1 {
			return piReply(board), nil
		}
		return piReply("可采用逆光拍摄。"), nil
	})
	client, runs, _ := openPublicApproval(t, env, actor, scope, boundary)
	var first, next runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, http.MethodPost, runs, piDraft("请给出两镜文字分镜", 0), nil, 202), &first)
	original := waitState(t, client, runs+"/"+first.RootRunId, "completed")
	ref := assistantQuote(t, original)
	ref.Shot = &app.StoryboardQuote{Board: 1, Position: 2, Version: domain.RawHash([]byte(board))}
	in := piDraft("这束光怎么拍？", int(original.State.ExecutionRevision))
	in["quoted_from"] = ref
	decode(t, requestJSON(t, client, http.MethodPost, runs, in, nil, 202), &next)
	path := runs + "/" + next.RootRunId
	waitState(t, client, path, "completed")
	var history struct {
		Input app.AuthorizedConversationInput `json:"input"`
	}
	decode(t, requestJSON(t, client, http.MethodGet, path, nil, nil, 200), &history)
	require.NotNil(t, history.Input.Quote)
	require.Equal(t, ref, history.Input.Quote.QuoteRef)
	require.Empty(t, history.Input.StoryboardTargets)
	mu.Lock()
	defer mu.Unlock()
	require.Len(t, prompts, 2)
	require.Contains(t, prompts[1], "第 1 组分镜中的第 2 个镜头")
	require.Contains(t, prompts[1], "灯塔亮起")
}
