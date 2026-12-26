package canvas_test

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/stretchr/testify/require"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// Exercise the same authenticated MCP client and persisted editor state as the live session.
func checkCanvasImageDrafts(t *testing.T, session *mcp.ClientSession, editor *canvas.Service, actor identity.Principal, board uuid.UUID) {
	t.Helper()
	ctx := t.Context()
	const description = "雨夜的末班车\n一把湿漉漉的红伞"
	type item = map[string]any
	build := func() *mcp.CallToolParams {
		return &mcp.CallToolParams{Name: "create_scene", Arguments: item{
			"operation_id": uuid.NewString(),
			"nodes": []item{
				{"kind": "text", "ref": "story", "title": "画面", "text": description},
				{"kind": "image", "ref": "plate", "title": "定帧", "prompt_ref": "story"},
			},
			"edges": []item{{"from": "story", "to": "plate"}},
		}}
	}
	before, err := editor.Get(ctx, actor, board)
	require.NoError(t, err)
	for name, change := range map[string]func(item, []item){
		"no link":            func(args item, _ []item) { delete(args, "edges") },
		"no prompt":          func(_ item, nodes []item) { delete(nodes[1], "prompt_ref") },
		"missing source":     func(_ item, nodes []item) { nodes[1]["prompt_ref"] = uuid.NewString() },
		"conflicting asset":  func(_ item, nodes []item) { nodes[1]["media_asset_id"] = uuid.NewString() },
		"conflicting prompt": func(_ item, nodes []item) { nodes[1]["text"] = "伪造" },
		"not image":          func(_ item, nodes []item) { nodes[1]["kind"] = "video" },
		"not text":           func(_ item, nodes []item) { nodes[0]["kind"] = "group" },
		"multiple inputs": func(args item, nodes []item) {
			args["nodes"] = append(nodes, item{"kind": "text", "ref": "other", "title": "其他", "text": "蓝伞"})
			args["edges"] = []item{{"from": "story", "to": "plate"}, {"from": "other", "to": "plate"}}
		},
	} {
		t.Run(name, func(t *testing.T) {
			params := build()
			args := params.Arguments.(item)
			change(args, args["nodes"].([]item))
			rejected, err := session.CallTool(t.Context(), params)
			require.NoError(t, err)
			require.True(t, rejected.IsError, "%+v", rejected.StructuredContent)
		})
	}
	unchanged, err := editor.Get(ctx, actor, board)
	require.NoError(t, err)
	require.Equal(t, before.Revision, unchanged.Revision)
	require.Equal(t, before.Nodes, unchanged.Nodes)
	require.Equal(t, before.Edges, unchanged.Edges)

	// Read IDs from the tool receipt instead of relying on node ordering.
	commit := func(params *mcp.CallToolParams, source uuid.UUID) (uuid.UUID, graph.Node) {
		t.Helper()
		created, err := session.CallTool(ctx, params)
		require.NoError(t, err)
		require.False(t, created.IsError, "%+v", created.StructuredContent)
		replay, err := session.CallTool(ctx, params)
		require.NoError(t, err)
		require.False(t, replay.IsError)
		require.Equal(t, created.StructuredContent, replay.StructuredContent)
		var receipt struct {
			Nodes []struct {
				Kind   string    `json:"kind"`
				ID     uuid.UUID `json:"node_id"`
				Prompt uuid.UUID `json:"prompt_node_id"`
			} `json:"created_nodes"`
			Edges []struct {
				Source uuid.UUID `json:"source_node_id"`
				Target uuid.UUID `json:"target_node_id"`
			} `json:"created_edges"`
		}
		raw, err := json.Marshal(created.StructuredContent)
		require.NoError(t, err)
		require.NoError(t, json.Unmarshal(raw, &receipt))
		require.Len(t, receipt.Edges, 1)
		if source == uuid.Nil {
			require.Len(t, receipt.Nodes, 2)
			require.Equal(t, "text", receipt.Nodes[0].Kind)
			source = receipt.Nodes[0].ID
		} else {
			require.Len(t, receipt.Nodes, 1)
		}
		draft := receipt.Nodes[len(receipt.Nodes)-1]
		require.Equal(t, "image", draft.Kind)
		require.NotEqual(t, uuid.Nil, source)
		require.Equal(t, source, draft.Prompt)
		require.Equal(t, source, receipt.Edges[0].Source)
		require.Equal(t, draft.ID, receipt.Edges[0].Target)
		scene, err := editor.Get(ctx, actor, board)
		require.NoError(t, err)
		require.Len(t, scene.Nodes, len(before.Nodes)+len(receipt.Nodes))
		require.Len(t, scene.Edges, len(before.Edges)+1)
		before = scene
		var picture graph.Node
		for _, node := range scene.Nodes {
			if node.ID == draft.ID {
				picture = node
			}
		}
		require.True(t, graph.IsDraft(picture))
		require.Nil(t, picture.RefID)
		require.Nil(t, picture.LastOperationID)
		require.NotNil(t, picture.Config.Draft.Composer)
		require.Equal(t, prompt.NewTextDraft(description).Document, picture.Config.Draft.Composer.Document)
		require.NotNil(t, picture.Config.Editor)
		require.NotNil(t, picture.Config.Editor.Parameters)
		require.Equal(t, "GENERATE", picture.Config.Editor.Parameters.Mode)
		return source, picture
	}
	text, first := commit(build(), uuid.Nil)
	_, alternate := commit(&mcp.CallToolParams{Name: "create_scene", Arguments: item{
		"operation_id": uuid.NewString(),
		"nodes":        []item{{"kind": "image", "ref": "variant", "title": "另一个定帧", "prompt_ref": text.String()}},
		"edges":        []item{{"from": text.String(), "to": "variant"}},
	}}, text)
	require.NotNil(t, first.Width)
	require.NotNil(t, first.Height)
	require.GreaterOrEqual(t, alternate.Y, first.Y+*first.Height+60)
	require.Less(t, alternate.X, first.X+*first.Width)
}
