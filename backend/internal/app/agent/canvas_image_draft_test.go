package agent

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

func TestCanvasImageDraftIsEditableAndNeverAMediaAsset(t *testing.T) {
	doc := emptyCanvasDocument()
	const description = "雨夜的末班车\n一把湿漉漉的红伞"
	text := canvasSceneNodeSpec{Kind: "text", Ref: "story", Title: "画面", Text: description}
	image := canvasSceneNodeSpec{Kind: "image", Ref: "plate", Title: "定帧", PromptRef: "story"}
	scene := canvasCreateSceneInput{Nodes: []canvasSceneNodeSpec{text, image}, Edges: []canvasSceneEdgeSpec{{From: text.Ref, To: image.Ref}}}
	command := uuid.New()
	first, report := compileCanvasCreateScene(doc, scene, command, nil)
	require.Nil(t, report)
	replay, report := compileCanvasCreateScene(doc, scene, command, nil)
	require.Nil(t, report)
	require.Equal(t, first, replay)
	out, err := canvas.ApplyOperations(doc, first.Operations)
	require.NoError(t, err)
	require.Len(t, out.Document.Nodes, 2)
	require.Len(t, out.Document.Edges, 1)
	picture := out.Document.Nodes[1]
	require.True(t, canvas.IsDraft(picture))
	require.Nil(t, picture.RefID)
	require.Nil(t, picture.LastOperationID)
	require.Equal(t, description, promptText(picture.Config.Draft.Composer.Document))
	require.Equal(t, "GENERATE", picture.Config.Editor.Parameters.Mode)
	require.Equal(t, out.Document.Nodes[0].ID, *first.CreatedNodes[1].PromptNodeID)
	require.Equal(t, picture.ID, first.CreatedEdges[0].TargetNodeID)

	// A later turn can illustrate the same prompt without duplicating the text.
	image.PromptRef = out.Document.Nodes[0].ID.String()
	extra, report := compileCanvasCreateScene(out.Document, canvasCreateSceneInput{
		Nodes: []canvasSceneNodeSpec{image}, Edges: []canvasSceneEdgeSpec{{From: image.PromptRef, To: image.Ref}},
	}, uuid.New(), nil)
	require.Nil(t, report)
	require.Len(t, extra.CreatedNodes, 1)
	require.Equal(t, out.Document.Nodes[0].ID, *extra.CreatedNodes[0].PromptNodeID)
	require.Equal(t, description, promptText(extra.Operations[0].Node.Config.Draft.Composer.Document))
	// Later variants use the next free row beside the same upstream text.
	firstImage := nodeBox(picture)
	alternate := nodeBox(*extra.Operations[0].Node)
	require.GreaterOrEqual(t, alternate.y, firstImage.y+firstImage.h+canvasCardGap)
	require.Less(t, alternate.x, firstImage.x+firstImage.w)
	require.False(t, alternate.overlaps(firstImage))
}

func TestCanvasImageDraftRejectsMissingAmbiguousOrPaidInputs(t *testing.T) {
	for name, change := range map[string]func(*canvasCreateSceneInput){
		"no link":            func(s *canvasCreateSceneInput) { s.Edges = nil },
		"no prompt":          func(s *canvasCreateSceneInput) { s.Nodes[1].PromptRef = "" },
		"missing source":     func(s *canvasCreateSceneInput) { s.Nodes[1].PromptRef = uuid.NewString() },
		"conflicting asset":  func(s *canvasCreateSceneInput) { s.Nodes[1].MediaAssetID = uuid.NewString() },
		"conflicting prompt": func(s *canvasCreateSceneInput) { s.Nodes[1].Text = "伪造" },
		"not image":          func(s *canvasCreateSceneInput) { s.Nodes[1].Kind = "video" },
		"not text":           func(s *canvasCreateSceneInput) { s.Nodes[0].Kind = "group" },
		"multiple inputs": func(s *canvasCreateSceneInput) {
			s.Nodes = append(s.Nodes, canvasSceneNodeSpec{Kind: "text", Ref: "other", Title: "其他", Text: "蓝伞"})
			s.Edges = append(s.Edges, canvasSceneEdgeSpec{From: "other", To: "plate"})
		},
	} {
		t.Run(name, func(t *testing.T) {
			scene := canvasCreateSceneInput{
				Nodes: []canvasSceneNodeSpec{{Kind: "text", Ref: "story", Title: "画面", Text: "雨夜"}, {Kind: "image", Ref: "plate", Title: "定帧", PromptRef: "story"}},
				Edges: []canvasSceneEdgeSpec{{From: "story", To: "plate"}},
			}
			change(&scene)
			result, report := compileCanvasCreateScene(emptyCanvasDocument(), scene, uuid.New(), nil)
			require.NotNil(t, report)
			require.Empty(t, result.Operations)
		})
	}
}

func TestApprovalCandidatePinsOnlyTheQuotedCanvasTarget(t *testing.T) {
	board, node := uuid.New(), uuid.New()
	var source aigateway.QuoteCanvasSource
	body, err := json.Marshal(map[string]any{"canvas_id": board, "node_id": node, "revision": 5})
	require.NoError(t, err)
	require.NoError(t, json.Unmarshal(body, &source))
	quote := aigateway.PendingCreationQuote{Source: source}
	got := operationCandidate(quote, &board, 5)
	require.Equal(t, node, got["node_id"])
	unbound := operationCandidate(aigateway.PendingCreationQuote{}, &board, 5)
	require.NotContains(t, unbound, "node_id")
}
