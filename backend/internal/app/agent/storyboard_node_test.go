package agent

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

func TestStoryboardNodesCarryStablePresentation(t *testing.T) {
	command := uuid.New()
	cards := []draftCard{{Kind: "scene", Title: "无关场景", Text: "背景"}, {Kind: "shot", Title: "远景", Text: "景别：远景\n画面描述：潮水涨起。\n对白：无"}, {Kind: "shot", Title: "近景", Text: "他回头。"}}
	ops := draftCardOperations(cards, nil, command)
	require.Nil(t, ops[0].Node.Config.Editor)
	for i := 1; i <= 2; i++ {
		node := ops[i].Node
		require.Equal(t, 200.0, *node.Height)
		require.Equal(t, draftNodeID(command, i), node.ID)
		require.NotNil(t, node.Config.Editor)
		var shot struct {
			Version  int
			Board    string
			Position int
			Count    int
		}
		require.NoError(t, json.Unmarshal(node.Config.Editor.Parameters.Values["storyboard"], &shot))
		require.Equal(t, 1, shot.Version)
		require.Equal(t, command.String(), shot.Board)
		require.Equal(t, i, shot.Position)
		require.Equal(t, 2, shot.Count)
		require.NotContains(t, string(node.Config.Editor.Parameters.Values["storyboard"]), "潮水")
		require.Equal(t, ops[i].Node, draftCardOperations(cards, nil, command)[i].Node)
	}
}

func TestStoryboardHeightFitsVisibleScript(t *testing.T) {
	script := "景别：远景\n运镜：固定\n时长：2 秒\n画面描述：雾散。\n对白：无"
	require.Equal(t, 200.0, storyboardHeight(script+"\n视频提示词："+strings.Repeat("星", 500)))
	require.Equal(t, 400.0, storyboardHeight(script+strings.Repeat("星", 500)))
}
