package agentbusiness_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

func TestStoryboardNodesCarryStablePresentation(t *testing.T) {
	db, boundary, router, actor, initial := realCanvasBoundary(t)
	status, created, message := businessToolRequest(t, router, initial, "canvas_create", "create", map[string]string{"name": "海边分镜"})
	require.Equal(t, http.StatusOK, status, message)
	var doc graph.Document
	require.NoError(t, json.Unmarshal(created.Result, &doc))
	scope := initial.Scope
	scope.CanvasID = &doc.ID
	grant := followupGrant(t, boundary, scope, uuid.New())

	// A long, collapsed prompt must not consume as much space as visible script.
	long := strings.Repeat("星", 500)
	cards := []map[string]string{
		{"kind": "scene", "title": "海边", "text": "清晨的海岸。"},
		{"kind": "shot", "title": "远景", "text": "景别：远景\n运镜：固定\n时长：2 秒\n画面描述：潮水涨起。\n对白：无\n视频提示词：" + long},
		{"kind": "shot", "title": "近景", "text": "景别：近景\n画面描述：" + long + "\n对白：无"},
	}
	raw, err := json.Marshal(map[string]any{"source_run_id": grant.RootRunID, "operation_id": uuid.New(), "cards": cards})
	require.NoError(t, err)
	input := domain.CallInput{Grant: grant, Input: raw, Call: domain.CallIdentity{
		TaskID: "drafts", CallID: "write", CheckpointID: "shots", Attempt: 1, ContractVersion: "v1", InputHash: domain.Hash(raw),
	}}
	written, err := boundary.AtomicTool(t.Context(), "canvas_append_drafts", input)
	require.NoError(t, err)
	replay, err := boundary.AtomicTool(t.Context(), "canvas_append_drafts", input)
	require.NoError(t, err)
	require.Equal(t, written.ReceiptID, replay.ReceiptID)
	require.JSONEq(t, string(written.Result), string(replay.Result))

	var delivery struct {
		Command uuid.UUID `json:"command_id"`
		Nodes   []struct {
			ID uuid.UUID `json:"node_id"`
		} `json:"nodes"`
	}
	require.NoError(t, json.Unmarshal(written.Result, &delivery))
	require.NotEqual(t, uuid.Nil, delivery.Command)
	require.Len(t, delivery.Nodes, len(cards))

	store := pgcanvas.NewScopedStore(db, nil, mediawire.NewWorkerCanvasProjectAccess)
	state, err := store.LoadYjs(t.Context(), actor, doc.ID)
	require.NoError(t, err)
	require.Len(t, state.CommandDocument.Nodes, len(cards))
	nodes := make(map[uuid.UUID]graph.Node, len(cards))
	for _, n := range state.CommandDocument.Nodes {
		nodes[n.ID] = n
	}
	for i, receipt := range delivery.Nodes {
		node, ok := nodes[receipt.ID]
		require.True(t, ok)
		content, err := node.TextInput()
		require.NoError(t, err)
		require.Equal(t, cards[i]["text"], content.PlainText)
		if i == 0 {
			require.Nil(t, node.Config.Editor)
			continue
		}
		require.NotNil(t, node.Height)
		require.Equal(t, []float64{200, 400}[i-1], *node.Height)
		require.NotNil(t, node.Config.Editor)
		require.NotNil(t, node.Config.Editor.Parameters)
		want := fmt.Sprintf(`{"version":1,"board":%q,"position":%d,"count":2}`, delivery.Command.String(), i)
		require.JSONEq(t, want, string(node.Config.Editor.Parameters.Values["storyboard"]))
	}
}
