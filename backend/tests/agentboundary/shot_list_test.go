package agentboundary_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

func shotListModel(raw json.RawMessage, count int) (domain.CallResult, error) {
	request := string(raw)
	var output string
	for _, item := range []struct{ label, text string }{
		{"画面描述", "夜幕中的站台"},
		{"首帧提示词", "车票迎着灯光"},
		{"视频提示词", "镜头向右跟拍"},
	} {
		if strings.Contains(request, "只返回新"+item.label) {
			output = item.text
			break
		}
	}
	if output == "" {
		if !strings.Contains(request, fmt.Sprintf("只交付 %d 张分镜", count)) || !strings.Contains(request, "玻璃窗反光") || strings.Contains(request, "隔壁场的秘密") {
			return domain.CallResult{}, fmt.Errorf("missing author count or invalid source")
		}
		var cards []map[string]string
		for i := 1; i <= count; i++ {
			cards = append(cards, map[string]string{"kind": "shot", "title": fmt.Sprintf("镜%d", i), "text": fmt.Sprintf("画面描述：站台%d\n景别：全景\n对白：再见\n首帧提示词：红车票%d\n视频提示词：列车离站%d", i, i, i)})
		}
		body, err := json.Marshal(map[string]any{"reply": "逐镜草稿", "cards": cards})
		if err != nil {
			return domain.CallResult{}, err
		}
		output = string(body)
	}
	body, err := json.Marshal(map[string]any{"output": output, "usage": map[string]int{"input_tokens": 4, "output_tokens": 4}, "stop_reason": "stop", "model_key": "boundary-fixture"})
	return completed(string(body), 0), err
}

type shotListTrial struct {
	client   *http.Client
	run      string
	canvasID uuid.UUID
	state    func() canvas.YjsState
	edit     func(graph.Operation)
	propose  func(uuid.UUID, string) (string, map[string]any)
}

func (s shotListTrial) check(t *testing.T, nodes []any) {
	ids := map[uuid.UUID]bool{}
	var rows [][3]uuid.UUID
	for i, r := range nodes {
		row := r.(map[string]any)
		source, shot := uuid.MustParse(row["node_id"].(string)), uuid.MustParse(row["shot_id"].(string))
		require.False(t, ids[source] || ids[shot])
		require.NotEqual(t, source, shot)
		ids[source], ids[shot] = true, true
		entry := [3]uuid.UUID{source}
		for j, kind := range []string{"image", "video"} {
			url := s.run + "/shot-drafts/" + source.String() + "/" + kind
			var receipt, repeat map[string]string
			decode(t, requestJSON(t, s.client, "POST", url, nil, nil, 200), &receipt)
			decode(t, requestJSON(t, s.client, "POST", url, nil, nil, 200), &repeat)
			require.Equal(t, receipt, repeat)
			require.Equal(t, s.canvasID.String(), receipt["canvas_id"])
			require.Equal(t, source.String(), receipt["source_node_id"])
			require.Equal(t, shot.String(), receipt["shot_id"])
			id := uuid.MustParse(receipt[kind+"_node_id"])
			require.False(t, ids[id])
			ids[id] = true
			entry[j+1] = id
			n := episodeNode(t, s.state(), id)
			require.Equal(t, kind, n.NodeType)
			want := fmt.Sprintf("%s%d", []string{"红车票", "列车离站"}[j], i+1)
			require.Equal(t, prompt.NewTextDraft(want).Document, n.Config.Draft.Composer.Document)
		}
		rows = append(rows, entry)
	}
	graphBefore := s.state().CommandDocument
	require.Len(t, graphBefore.Nodes, len(rows)*3)
	require.Len(t, graphBefore.Edges, len(rows)*2)
	for _, entry := range rows {
		for _, target := range entry[1:] {
			edge := uuid.NewSHA1(target, []byte("source"))
			found := false
			for _, e := range graphBefore.Edges {
				if e.ID == edge {
					require.Equal(t, entry[0], e.SourceNodeID)
					require.Equal(t, target, e.TargetNodeID)
					found = true
				}
			}
			require.True(t, found)
		}
	}
	if len(rows) == 2 {
		target := rows[0][1]
		s.edit(graph.Operation{Type: "disconnect", NodeID: uuid.NewSHA1(target, []byte("source"))})
		requestJSON(t, s.client, "POST", s.run+"/shot-drafts/"+rows[0][0].String()+"/image", nil, nil, 404)
		requestJSON(t, s.client, "POST", s.run+"/shot-drafts/"+rows[0][1].String()+"/video", nil, nil, 404)
		require.Len(t, s.state().CommandDocument.Nodes, 6)
		return
	}
	s.revise(t, rows[2], graphBefore)
	// A stale paired decision cannot partially rewrite the source when the
	// author edits the prompt or removes its edge after the proposal.
	for i, field := range []string{"image_prompt", "video_prompt"} {
		source, linked := rows[i][0], rows[i][i+1]
		before := episodeNode(t, s.state(), source)
		url, proposal := s.propose(source, field)
		require.Contains(t, proposal, "linked")
		if i == 0 {
			n := episodeNode(t, s.state(), linked)
			draft := prompt.NewTextDraft("作者亲自改的提示词")
			op := canvasfixture.Field(linked, []string{"config", "draft"}, map[string]any{"draft": graph.Draft{Composer: &draft}})
			yes := true
			op.ExpectedExists = &yes
			var err error
			op.Expected, err = json.Marshal(map[string]any{"draft": n.Config.Draft})
			require.NoError(t, err)
			s.edit(op)
		} else {
			s.edit(graph.Operation{Type: "disconnect", NodeID: uuid.NewSHA1(linked, []byte("source"))})
		}
		beforeDecision := s.state().CommandDocument
		requestJSON(t, s.client, "POST", url, map[string]string{"decision": "adopted"}, nil, 409)
		require.Equal(t, before, episodeNode(t, s.state(), source))
		require.Equal(t, beforeDecision, s.state().CommandDocument)
		requestJSON(t, s.client, "POST", url, map[string]string{"decision": "discarded"}, nil, 200)
	}
}

func (s shotListTrial) revise(t *testing.T, row [3]uuid.UUID, doc graph.Document) {
	source, image, video := row[0], row[1], row[2]
	for _, item := range []struct {
		field  string
		target uuid.UUID
	}{
		{"description", uuid.Nil}, {"image_prompt", image}, {"video_prompt", video},
	} {
		url, proposal := s.propose(source, item.field)
		if item.target != uuid.Nil {
			require.Contains(t, proposal, "linked")
			require.Equal(t, item.target.String(), proposal["linked"].(map[string]any)["node_id"])
		} else {
			require.NotContains(t, proposal, "linked")
			original := episodeNode(t, s.state(), source)
			input, e := original.TextInput()
			require.NoError(t, e)
			s.edit(editorField(t, original, "text_content", map[string]string{"text": strings.Replace(input.PlainText, "对白：再见", "对白：不要忘记这张票", 1)}))
		}
		var result, replay map[string]any
		decode(t, requestJSON(t, s.client, "POST", url, map[string]string{"decision": "adopted"}, nil, 200), &result)
		decode(t, requestJSON(t, s.client, "POST", url, map[string]string{"decision": "adopted"}, nil, 200), &replay)
		require.Equal(t, result, replay)
		require.Equal(t, "adopted", result["status"])
	}
	state := s.state()
	require.ElementsMatch(t, doc.Edges, state.CommandDocument.Edges)
	require.Len(t, state.CommandDocument.Nodes, len(doc.Nodes))
	for _, n := range doc.Nodes {
		if n.ID != source && n.ID != image && n.ID != video {
			require.Equal(t, n, episodeNode(t, state, n.ID))
		}
	}
	input, e := episodeNode(t, state, source).TextInput()
	require.NoError(t, e)
	require.Equal(t, "画面描述：夜幕中的站台\n景别：全景\n对白：不要忘记这张票\n首帧提示词：车票迎着灯光\n视频提示词：镜头向右跟拍", input.PlainText)
	require.Equal(t, prompt.NewTextDraft("车票迎着灯光").Document, episodeNode(t, state, image).Config.Draft.Composer.Document)
	require.Equal(t, prompt.NewTextDraft("镜头向右跟拍").Document, episodeNode(t, state, video).Config.Draft.Composer.Document)
}
