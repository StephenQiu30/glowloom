package agent

import (
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

func emptyCanvasDocument() canvasdomain.Document {
	return canvasdomain.Document{
		ID:               uuid.New(),
		ProjectID:        uuid.New(),
		Name:             "短剧主画布",
		SchemaVersion:    1,
		OperationVersion: 1,
		Revision:         1,
		Nodes:            []canvasdomain.Node{},
		Edges:            []canvasdomain.Edge{},
	}
}

func TestCanvasMCPComposerPreview(t *testing.T) {
	draft := prompt.NewTextDraft("蓝伞\n站台")
	node := canvasdomain.Node{NodeType: canvasdomain.NodeTypeText, Config: canvasdomain.NodeConfig{Composer: &draft}}
	if got := extractNodeTextPreview(node, 2); got != "蓝伞…" {
		t.Fatalf("preview = %q", got)
	}
	if got := extractNodeTextPreview(node, 0); got != "蓝伞\n站台" {
		t.Fatalf("detail = %q", got)
	}
	node.NodeType = canvasdomain.NodeTypeImage
	if got := extractNodeTextPreview(node, 0); got != "" {
		t.Fatalf("unexpected media prompt = %q", got)
	}
}

func TestCanvasMCPGuidesProgressiveDisclosure(t *testing.T) {
	defaultGuide := renderCanvasMCPGuide(nil)
	topics, ok := defaultGuide["topics"].([]string)
	if !ok || len(topics) != 1 || topics[0] != "quickstart" {
		t.Fatalf("expected default quickstart topic, got %#v", defaultGuide["topics"])
	}
	if !strings.Contains(defaultGuide["guide"].(string), "canvas_create_scene") {
		t.Fatalf("expected quickstart guide to mention canvas_create_scene")
	}

	multi := renderCanvasMCPGuide([]string{"layout", "edges", "nonexistent"})
	if got := multi["topics"].([]string); len(got) != 2 || got[0] != "layout" || got[1] != "edges" {
		t.Fatalf("unexpected resolved topics: %#v", got)
	}
	if unk := multi["unknown_topics"].([]string); len(unk) != 1 || unk[0] != "nonexistent" {
		t.Fatalf("expected unknown_topics to record invalid topic, got %#v", unk)
	}
}

func TestCompileCanvasCreateSceneGroupFlowAndAutoRight(t *testing.T) {
	doc := emptyCanvasDocument()
	existingW, existingH := 400.0, 260.0
	existingText := "已有卡片"
	doc.Nodes = append(doc.Nodes, canvasdomain.Node{
		ID:         uuid.New(),
		Title:      "已有内容",
		NodeType:   canvasdomain.NodeTypeText,
		NodeAction: canvasdomain.NodeActionResource,
		X:          100,
		Y:          120,
		Width:      &existingW,
		Height:     &existingH,
		Config:     canvasdomain.NodeConfig{Text: &existingText, Format: "markdown", FormatVersion: 1},
		ZIndex:     1,
	})

	allowedAsset := uuid.New()
	verifyMedia := func(assetID uuid.UUID, expectedKind string) error {
		if assetID == allowedAsset && expectedKind == "image" {
			return nil
		}
		return errors.New("not found")
	}

	cmdID := uuid.New()
	input := canvasCreateSceneInput{
		Placement: "auto_right",
		Layout:    "flow_horizontal",
		Nodes: []canvasSceneNodeSpec{
			{Ref: "act1", Kind: "group", Title: "第一幕 · 冲突开场"},
			{Ref: "scene1", Kind: "text", Title: "场次 1", Text: "雨夜巷口重逢", ParentRef: "act1"},
			{Ref: "scene2", Kind: "text", Title: "场次 2", Text: "反转揭示身份", ParentRef: "act1"},
			{Ref: "note1", Kind: "sticky_note", Title: "导演提示", Text: "前三秒给强钩子", Color: "cyan", FontSize: "body", ParentRef: "act1"},
			{Ref: "img1", Kind: "image", Title: "角色定妆照", MediaAssetID: allowedAsset.String()},
		},
		Edges: []canvasSceneEdgeSpec{
			{From: "scene1", To: "scene2"},
			{From: "act1", To: "img1"},
		},
	}

	compiled, report := compileCanvasCreateScene(doc, input, cmdID, verifyMedia)
	if report != nil {
		t.Fatalf("expected clean compilation, got errors: %+v", report.Errors)
	}
	if len(compiled.CreatedNodes) != 5 {
		t.Fatalf("expected 5 created nodes, got %d", len(compiled.CreatedNodes))
	}
	if len(compiled.CreatedEdges) != 2 {
		t.Fatalf("expected 2 created edges, got %d", len(compiled.CreatedEdges))
	}

	// Verify auto_right places all new nodes to the right of existing node (100+400=500 -> >= 620)
	if compiled.Bounds.MinX < 620 {
		t.Fatalf("expected auto_right min_x >= 620, got %v", compiled.Bounds.MinX)
	}

	byRef := map[string]canvasCreatedNodeReceipt{}
	for _, n := range compiled.CreatedNodes {
		byRef[n.Ref] = n
	}
	act := byRef["act1"]
	s1 := byRef["scene1"]
	s2 := byRef["scene2"]
	if s1.ParentID == nil || *s1.ParentID != act.NodeID {
		t.Fatalf("expected scene1 parent to be act1")
	}
	// flow_horizontal places scene2 strictly to the right of scene1
	if s2.X <= s1.X+s1.Width {
		t.Fatalf("expected scene2 (%v) to the right of scene1 (%v+%v)", s2.X, s1.X, s1.Width)
	}
	// Group bounding box must contain all children
	if act.X > s1.X || act.Y > s1.Y || act.X+act.Width < s2.X+s2.Width || act.Y+act.Height < s2.Y+s2.Height {
		t.Fatalf("group %+v does not enclose children s1=%+v s2=%+v", act, s1, s2)
	}

	// Deterministic replay produces exact same UUIDs
	replay, replayReport := compileCanvasCreateScene(doc, input, cmdID, verifyMedia)
	if replayReport != nil {
		t.Fatalf("unexpected replay error: %+v", replayReport)
	}
	for i := range compiled.CreatedNodes {
		if compiled.CreatedNodes[i].NodeID != replay.CreatedNodes[i].NodeID {
			t.Fatalf("node ID not deterministic at %d", i)
		}
	}

	// ApplyOperations must succeed and produce a valid canvas graph
	outcome, err := canvasdomain.ApplyOperations(doc, compiled.Operations)
	if err != nil {
		t.Fatalf("ApplyOperations failed: %v", err)
	}
	if len(outcome.Document.Nodes) != 6 || len(outcome.Document.Edges) != 2 {
		t.Fatalf("unexpected resulting graph: nodes=%d edges=%d", len(outcome.Document.Nodes), len(outcome.Document.Edges))
	}
}

func TestCompileCanvasCreateSceneValidationSelfRepairErrors(t *testing.T) {
	doc := emptyCanvasDocument()
	input := canvasCreateSceneInput{
		Nodes: []canvasSceneNodeSpec{
			{Ref: "g1", Kind: "group", Title: "分组A", ParentRef: "g2"},
			{Ref: "g2", Kind: "group", Title: "分组B", ParentRef: "g1"},
			{Ref: "note1", Kind: "sticky_note", Title: "便签", Text: "不能连线", Color: "invalid_color"},
			{Ref: "card1", Kind: "text", Title: "卡片", Text: "正文"},
			{Ref: "img1", Kind: "image", Title: "假图", MediaAssetID: uuid.New().String()},
		},
		Edges: []canvasSceneEdgeSpec{
			{From: "note1", To: "card1"},
		},
	}

	_, report := compileCanvasCreateScene(doc, input, uuid.New(), func(uuid.UUID, string) error {
		return errors.New("forbidden")
	})
	if report == nil || report.OK {
		t.Fatalf("expected validation report failure")
	}
	codes := map[string]bool{}
	for _, issue := range report.Errors {
		codes[issue.Code] = true
	}
	for _, want := range []string{"parent_cycle", "invalid_sticky_color", "media_asset_not_found", "sticky_note_cannot_connect"} {
		if !codes[want] {
			t.Fatalf("expected error code %q in %+v", want, report.Errors)
		}
	}
}

func TestCompileCanvasPatchAndDeleteOperations(t *testing.T) {
	doc := emptyCanvasDocument()
	cmdID := uuid.New()
	compiled, report := compileCanvasCreateScene(doc, canvasCreateSceneInput{
		Layout: "grid",
		Nodes: []canvasSceneNodeSpec{
			{Ref: "c1", Kind: "text", Title: "旧标题", Text: "旧正文"},
			{Ref: "c2", Kind: "text", Title: "卡片2", Text: "正文2"},
			{Ref: "n1", Kind: "sticky_note", Title: "旧便签", Text: "旧提醒", Color: "yellow"},
		},
	}, cmdID, nil)
	if report != nil {
		t.Fatalf("setup create failed: %+v", report)
	}
	created, err := canvasdomain.ApplyOperations(doc, compiled.Operations)
	if err != nil {
		t.Fatalf("setup ApplyOperations failed: %v", err)
	}
	doc = created.Document

	byRef := map[string]uuid.UUID{}
	for _, item := range compiled.CreatedNodes {
		byRef[item.Ref] = item.NodeID
	}

	newTitle := "新标题"
	newText := "更新后的 Markdown 正文"
	newColor := "purple"
	newNoteText := "更新后的便签内容"
	patchOps, patchReport := compileCanvasPatchOperations(doc, canvasPatchNodesInput{
		ExpectedRevision: 2,
		Updates: []canvasPatchNodeSpec{
			{NodeID: byRef["c1"], Title: &newTitle, Text: &newText},
			{NodeID: byRef["n1"], Color: &newColor, Text: &newNoteText},
		},
		AddEdges: []canvasSceneEdgeSpec{
			{From: byRef["c1"].String(), To: byRef["c2"].String()},
		},
	}, uuid.New())
	if patchReport != nil {
		t.Fatalf("expected valid patch, got %+v", patchReport)
	}
	patched, err := canvasdomain.ApplyOperations(doc, patchOps)
	if err != nil {
		t.Fatalf("patch ApplyOperations failed: %v", err)
	}
	doc = patched.Document
	if len(doc.Edges) != 1 {
		t.Fatalf("expected 1 added edge, got %d", len(doc.Edges))
	}

	delOps, delReport := compileCanvasDeleteOperations(doc, canvasDeleteElementsInput{
		ExpectedRevision: 3,
		EdgeIDs:          []uuid.UUID{doc.Edges[0].ID},
		NodeIDs:          []uuid.UUID{byRef["n1"]},
	})
	if delReport != nil {
		t.Fatalf("expected valid delete ops, got %+v", delReport)
	}
	afterDel, err := canvasdomain.ApplyOperations(doc, delOps)
	if err != nil {
		t.Fatalf("delete ApplyOperations failed: %v", err)
	}
	if len(afterDel.Document.Nodes) != 2 || len(afterDel.Document.Edges) != 0 {
		t.Fatalf("expected 2 nodes and 0 edges after delete, got nodes=%d edges=%d", len(afterDel.Document.Nodes), len(afterDel.Document.Edges))
	}
}

func TestAgentGridAlignsVariableCardsAndPreservesEditableSizes(t *testing.T) {
	customWidth := 602.0
	input := canvasCreateSceneInput{Columns: 2, Nodes: []canvasSceneNodeSpec{
		{Ref: "first", Kind: "text", Title: "人物", Text: "阿雨"},
		{Ref: "image", Kind: "image", Title: "角色图", MediaAssetID: uuid.NewString()},
		{Ref: "second", Kind: "text", Title: "第二幕", Text: "长镜头", Width: &customWidth},
		{Ref: "video", Kind: "video", Title: "片段", MediaAssetID: uuid.NewString()},
	}}
	created, report := compileCanvasCreateScene(emptyCanvasDocument(), input, uuid.New(), nil)
	require.Nil(t, report)
	a, image, b, video := created.CreatedNodes[0], created.CreatedNodes[1], created.CreatedNodes[2], created.CreatedNodes[3]
	require.Equal(t, a.X, b.X)
	require.Equal(t, image.X, video.X)
	require.GreaterOrEqual(t, image.X, b.X+b.Width+canvasCardGap)
	require.GreaterOrEqual(t, b.Y, image.Y+image.Height+canvasCardGap)
	require.Equal(t, []float64{320, 320, customWidth, 320, 320, 560, 315}, []float64{a.Width, a.Height, b.Width, image.Width, image.Height, video.Width, video.Height})
}

func TestAgentTimelineUsesStoredFootprint(t *testing.T) {
	w, h := canvasdomain.TimelineSize()
	require.Equal(t, []float64{1200, 208}, []float64{*w, *h})
	oldWidth, oldHeight := 640.0, 360.0
	legacy := canvasdomain.Node{NodeType: canvasdomain.NodeTypeTimeline, Width: &oldWidth, Height: &oldHeight}
	require.Equal(t, canvasBox{w: 640, h: 360}, nodeBox(legacy))
	legacy.Width, legacy.Height = w, h
	require.Equal(t, canvasBox{w: 1200, h: 208}, nodeBox(legacy))
}

func TestAgentPlacementRespectsNegativeCoordinatesAndMissingSizes(t *testing.T) {
	nodes := []canvasdomain.Node{
		{NodeType: canvasdomain.NodeTypeVideo, X: -700, Y: -900},
		{NodeType: canvasdomain.NodeTypeTimeline, X: -1100, Y: -620},
	}
	require.Equal(t, canvasBounds{MinX: -1100, MinY: -900, MaxX: 100, MaxY: -412}, computeDocumentBounds(nodes))
	x, y := canvasAnchor(nodes, "auto_right", 320, 320)
	require.Equal(t, []float64{220, -900}, []float64{x, y})
	x, y = canvasAnchor(nodes, "auto_below", 320, 320)
	require.Equal(t, []float64{-1100, -292}, []float64{x, y})
	require.Nil(t, nodes[0].Width)
	require.Nil(t, nodes[1].Height)
}

func TestAgentAppendsToExistingGroupWithoutCoveringOrMovingMembers(t *testing.T) {
	doc := emptyCanvasDocument()
	seed, report := compileCanvasCreateScene(doc, canvasCreateSceneInput{Nodes: []canvasSceneNodeSpec{
		{Ref: "g", Kind: "group", Title: "角色组"},
		{Ref: "a", Kind: "text", Title: "主角", Text: "阿雨", ParentRef: "g"},
	}}, uuid.New(), nil)
	require.Nil(t, report)
	accepted, err := canvasdomain.ApplyOperations(doc, seed.Operations)
	require.NoError(t, err)
	group, old := seed.CreatedNodes[0], seed.CreatedNodes[1]
	input := canvasCreateSceneInput{Nodes: []canvasSceneNodeSpec{
		{Ref: "b", Kind: "text", Title: "配角", Text: "小北", ParentRef: group.NodeID.String()},
		{Ref: "c", Kind: "text", Title: "片尾", Text: "夕阳"},
	}}
	added, report := compileCanvasCreateScene(accepted.Document, input, uuid.New(), nil)
	require.Nil(t, report)
	require.Len(t, added.Operations, 2)
	child, standalone := added.CreatedNodes[0], added.CreatedNodes[1]
	require.GreaterOrEqual(t, child.X, old.X+old.Width)
	require.LessOrEqual(t, child.X+child.Width, group.X+group.Width)
	require.LessOrEqual(t, child.Y+child.Height, group.Y+group.Height)
	require.Equal(t, group.X+group.Width+canvasdomain.NodeBatchGap, standalone.X)
	next, err := canvasdomain.ApplyOperations(accepted.Document, added.Operations)
	require.NoError(t, err)
	require.Equal(t, accepted.Document.Nodes, next.Document.Nodes[:2])
	_, report = compileCanvasCreateScene(next.Document, input, uuid.New(), nil)
	require.NotNil(t, report)
	require.Equal(t, "group_space_exhausted", report.Errors[0].Code)
}

func TestAgentManualCoordinatesAreExactAndOriginFindsTheNextRow(t *testing.T) {
	doc := emptyCanvasDocument()
	x, y := 80.25, 80.5
	input := canvasCreateSceneInput{Layout: "manual", Nodes: []canvasSceneNodeSpec{
		{Ref: "a", Kind: "text", Title: "自定位置", Text: "分镜", X: &x, Y: &y},
	}}
	original, report := compileCanvasCreateScene(doc, input, uuid.New(), nil)
	require.Nil(t, report)
	a := original.CreatedNodes[0]
	require.Equal(t, x, a.X)
	require.Equal(t, y, a.Y)
	applied, err := canvasdomain.ApplyOperations(doc, original.Operations)
	require.NoError(t, err)
	manual, report := compileCanvasCreateScene(applied.Document, input, uuid.New(), nil)
	require.Nil(t, report)
	require.Len(t, manual.Warnings, 1)
	require.Equal(t, "manual_overlap_detected", manual.Warnings[0].Code)
	require.Equal(t, x, manual.CreatedNodes[0].X)
	input.Layout, input.Placement = "grid", "origin"
	placed, report := compileCanvasCreateScene(applied.Document, input, uuid.New(), nil)
	require.Nil(t, report)
	require.GreaterOrEqual(t, placed.CreatedNodes[0].Y, y+a.Height+canvasCardGap)
}

func TestAgentDraftsAndMediaUseFirstFreeRowAfterSource(t *testing.T) {
	manualWidth, manualHeight := 960.0, 470.0
	old := canvasdomain.Node{ID: uuid.New(), NodeType: canvasdomain.NodeTypeGroup, X: -110, Y: -600, Width: &manualWidth, Height: &manualHeight}
	ops := draftCardOperations([]draftCard{{Kind: "shot", Title: "01", Text: "首镜"}, {Kind: "shot", Title: "02", Text: "第二镜"}}, []canvasdomain.Node{old}, uuid.New())
	source := *ops[0].Node
	require.Equal(t, old.X+manualWidth+canvasdomain.NodeBatchGap, source.X)
	require.Equal(t, old.Y, source.Y)
	require.Equal(t, source.X+*source.Width+canvasCardGap, ops[1].Node.X)
	nearby := old
	nearby.X, nearby.Y = source.X+420, source.Y+*source.Height+canvasCardGap
	far := old
	far.X, far.Y = source.X, 10000
	for _, nodes := range [][]canvasdomain.Node{{source, nearby, far}, {far, nearby, source}} {
		media, err := shotMediaOperations(source, shotMediaDraft{NodeID: uuid.New(), ShotID: uuid.New(), Kind: canvasdomain.NodeTypeVideo}, nodes)
		require.NoError(t, err)
		n := media[0].Node
		require.Equal(t, source.X, n.X)
		require.Equal(t, nearby.Y+manualHeight+canvasCardGap, n.Y)
		require.Equal(t, 560.0, *n.Width)
		require.Equal(t, 315.0, *n.Height)
	}
}

func TestRecoverDraftCommandFromUnchangedLargeCanvas(t *testing.T) {
	doc := emptyCanvasDocument()
	doc.Revision = 30
	for i := range 261 {
		doc.Nodes = append(doc.Nodes, canvasdomain.Node{ID: uuid.New(), X: float64(i%3) * 380, Y: float64(i/3) * 380})
	}
	cards := []draftCard{{Kind: "character", Title: "Mina", Text: "A traveller."}, {Kind: "scene", Title: "Dusk", Text: "Pier at sunset."}}
	command, session := uuid.New(), uuid.New()
	ops := draftCardOperations(cards, doc.Nodes, command)
	seq := canvas.Revision(29)
	want := canvas.YjsCommandInput{SessionID: session, CommandID: command, ExpectedRevision: doc.Revision, ExpectedCommitSeq: &seq, Operations: ops}
	doc.Revision++
	for _, op := range ops {
		doc.Nodes = append(doc.Nodes, *op.Node)
	}
	replay, err := replayDraftCommand(doc, seq+1, cards, session, command)
	require.NoError(t, err)
	require.Equal(t, want, replay)
	require.Len(t, doc.Nodes, 263)
	other := append([]draftCard(nil), cards...)
	other[0].Text = "Different"
	_, err = replayDraftCommand(doc, seq+1, other, session, command)
	require.Error(t, err)
	_, err = replayDraftCommand(doc, seq+1, cards[:1], session, command)
	require.Error(t, err)
	doc.Nodes = doc.Nodes[:262]
	_, err = replayDraftCommand(doc, seq+1, cards, session, command)
	require.Error(t, err)
}

func TestAgentFlowOrdersDisconnectedCardsAndRespectsEdgesBetweenGroupChildren(t *testing.T) {
	for _, flow := range []string{"flow_horizontal", "flow_vertical"} {
		t.Run(flow, func(t *testing.T) {
			input := canvasCreateSceneInput{Layout: flow, Nodes: []canvasSceneNodeSpec{
				{Ref: "b", Kind: "group", Title: "第二幕"},
				{Ref: "b1", Kind: "text", Title: "镜头三", Text: "烟花", ParentRef: "b"},
				{Ref: "a", Kind: "group", Title: "第一幕"},
				{Ref: "a1", Kind: "text", Title: "镜头一", Text: "车站", ParentRef: "a"},
				{Ref: "a2", Kind: "text", Title: "镜头二", Text: "列车", ParentRef: "a"},
			}, Edges: []canvasSceneEdgeSpec{{From: "a2", To: "b1"}}}
			scene, report := compileCanvasCreateScene(emptyCanvasDocument(), input, uuid.New(), nil)
			require.Nil(t, report)
			before := func(a, b canvasCreatedNodeReceipt) {
				if flow == "flow_horizontal" {
					require.Greater(t, b.X, a.X+a.Width)
				} else {
					require.Greater(t, b.Y, a.Y+a.Height)
				}
			}
			nodes := scene.CreatedNodes
			before(nodes[2], nodes[0])
			before(nodes[3], nodes[4])
			require.LessOrEqual(t, nodes[4].X+nodes[4].Width, nodes[2].X+nodes[2].Width)
			require.LessOrEqual(t, nodes[4].Y+nodes[4].Height, nodes[2].Y+nodes[2].Height)
		})
	}
}

func TestAgentGridWrapsToAvailableGroupWidthUnlessColumnsAreExplicit(t *testing.T) {
	doc := emptyCanvasDocument()
	w, h := 760.0, 920.0
	group := canvasdomain.Node{
		ID: uuid.New(), Title: "创意", NodeType: canvasdomain.NodeTypeGroup, NodeAction: canvasdomain.NodeActionResource,
		Width: &w, Height: &h, Config: canvasdomain.NodeConfig{Collapsed: new(bool)},
	}
	doc.Nodes = append(doc.Nodes, group)
	input := canvasCreateSceneInput{}
	for _, ref := range []string{"a", "b", "c"} {
		input.Nodes = append(input.Nodes, canvasSceneNodeSpec{Ref: ref, Kind: "text", Title: ref, Text: ref, ParentRef: group.ID.String()})
	}
	scene, report := compileCanvasCreateScene(doc, input, uuid.New(), nil)
	require.Nil(t, report)
	a, b, c := scene.CreatedNodes[0], scene.CreatedNodes[1], scene.CreatedNodes[2]
	require.Equal(t, a.Y, b.Y)
	require.Equal(t, a.X, c.X)
	require.Greater(t, c.Y, a.Y+a.Height)
	require.LessOrEqual(t, b.X+b.Width, w)
	require.LessOrEqual(t, c.Y+c.Height, h)
	input.Columns = 3
	_, report = compileCanvasCreateScene(doc, input, uuid.New(), nil)
	require.NotNil(t, report)
	require.Equal(t, "group_space_exhausted", report.Errors[0].Code)
}

func TestAgentFlowAlignsBranchesByUpstreamAndCentersMerge(t *testing.T) {
	for _, horizontal := range []bool{true, false} {
		cards := []canvasBox{{w: 200, h: 120}, {w: 200, h: 120}, {w: 200, h: 120}, {w: 200, h: 120}, {w: 240, h: 160}}
		layers := flowLayers([]int{0, 1, 2, 3, 4}, map[int]int{0: -1, 1: -1, 2: -1, 3: -1, 4: -1}, []resolvedCanvasEdge{
			{fromIx: 0, toIx: 3}, {fromIx: 1, toIx: 2}, {fromIx: 3, toIx: 4}, {fromIx: 2, toIx: 4},
		})
		w, h := arrangeFlow(cards, layers, horizontal)
		cross := func(b canvasBox) float64 {
			if horizontal {
				return b.y + b.h/2
			}
			return b.x + b.w/2
		}
		require.Equal(t, cross(cards[0]), cross(cards[3]))
		require.Equal(t, cross(cards[1]), cross(cards[2]))
		require.Equal(t, (cross(cards[2])+cross(cards[3]))/2, cross(cards[4]))
		for i, b := range cards {
			require.LessOrEqual(t, b.x+b.w, w)
			require.LessOrEqual(t, b.y+b.h, h)
			for _, other := range cards[:i] {
				require.False(t, b.overlaps(other))
			}
		}
	}
}

func TestCanvasPatchEditorTextKeepsNodeAndBindings(t *testing.T) {
	doc := emptyCanvasDocument()
	draft := prompt.NewTextDraft("第一镜\n旧结尾")
	draft.References = []prompt.Reference{{
		ID: "cover", Role: "reference", MediaKind: "image", BindingGeneration: 1,
		Source: prompt.ReferenceSource{Kind: "media", SourceID: uuid.NewString(), SourceVersion: "1"},
	}}
	draft.LabelState.HighWater["image"] = 2
	draft.LabelState.Allocations["cover"] = prompt.LabelAllocation{LabelKind: "image", Ordinal: 2}
	draft.LabelState.Allocations["removed"] = prompt.LabelAllocation{LabelKind: "image", Ordinal: 1}
	require.NoError(t, draft.Validate())
	node := canvasdomain.Node{
		ID: uuid.New(), NodeType: canvasdomain.NodeTypeText, NodeAction: canvasdomain.NodeActionResource,
		Title: "回信", X: 512, Y: 80, ZIndex: 1,
		Config: canvasdomain.NodeConfig{Format: "tiptap", FormatVersion: 1, Composer: &draft},
	}
	doc.Nodes = []canvasdomain.Node{node}
	text, format := "第一镜\n\n续写第二镜", "plain"
	for _, update := range []canvasPatchNodeSpec{
		{NodeID: node.ID, Text: &text},
		{NodeID: node.ID, Format: &format},
	} {
		ops, report := compileCanvasPatchOperations(doc, canvasPatchNodesInput{
			ExpectedRevision: 1, Updates: []canvasPatchNodeSpec{update},
		}, uuid.New())
		require.Nil(t, report)
		require.Len(t, ops, 1)
		result, err := canvasdomain.ApplyOperations(doc, ops)
		require.NoError(t, err)
		require.Len(t, result.Document.Nodes, 1)
		got := result.Document.Nodes[0]
		require.Equal(t, node.ID, got.ID)
		require.Equal(t, node.Title, got.Title)
		require.Equal(t, node.X, got.X)
		require.Equal(t, node.Y, got.Y)
		require.Nil(t, got.Config.Text)
		require.Equal(t, "tiptap", got.Config.Format)
		require.NotNil(t, got.Config.Composer)
		require.Equal(t, draft.LabelState, got.Config.Composer.LabelState)
		require.Equal(t, draft.References, got.Config.Composer.References)
		want := "第一镜\n旧结尾"
		if update.Text != nil {
			want = *update.Text
		}
		require.Equal(t, want, promptText(got.Config.Composer.Document))
		require.Equal(t, "第一镜\n旧结尾", promptText(draft.Document))
	}
}

func TestVisualSuggestionKeepsOneLookAndPreservesOriginalReceipt(t *testing.T) {
	run, ep := uuid.New(), uuid.New()
	cmd := uuid.NewSHA1(run, []byte(stageAssetsTool))
	first := "Aurelia picks up the chips. 【生图建议】 主卧，孕装，侧面与背面"
	d := draftDelivery{Status: "staged", CommandID: cmd, EpisodeID: &ep, Source: &scriptExcerptPin{}, Candidates: []stagedAsset{{ID: stageKey(cmd, 0), Kind: "character", Title: "Aurelia", Text: first}}}
	original, err := stagedCandidate(d, run, 0)
	require.NoError(t, err)
	d.Candidates[0].Text += " 【生图建议】走廊，墨镜与礼服"
	alternate, err := stagedCandidate(d, run, 0)
	require.NoError(t, err)
	require.Equal(t, "Aurelia picks up the chips.", alternate.Description)
	require.Equal(t, "主卧，孕装，侧面与背面", alternate.Prompt)
	require.Equal(t, original.Prompt, alternate.Prompt)
	require.NotEqual(t, original.Source.Digest, alternate.Source.Digest)
	require.Contains(t, d.Candidates[0].Text, "墨镜与礼服")
}
func TestSupplementedPropKeepsVisualDraftAfterStaging(t *testing.T) {
	run, ep := uuid.New(), uuid.New()
	cmd := uuid.NewSHA1(run, []byte(stageAssetsTool))
	d := draftDelivery{Status: "staged", CommandID: cmd, EpisodeID: &ep, Source: &scriptExcerptPin{},
		Candidates: []stagedAsset{{ID: stageKey(cmd, 0), Kind: "prop", Title: "Gold watch", Text: "物主待核对"}}}
	card, err := stagedCandidate(d, run, 0)
	require.NoError(t, err)
	require.Contains(t, card.Prompt, "表冠")
	require.NotContains(t, card.Prompt, "待核对")
	require.Equal(t, "物主待核对", card.Description)
}

func TestVisualCardsAreEditableImageNodes(t *testing.T) {
	doc := emptyCanvasDocument()
	command := uuid.New()
	cards := []draftCard{
		{Kind: "character", Title: "Maris", Text: "第8集 “Maris”【生图建议】灰褐工装，头肩特写与三视图"},
		{Kind: "scene", Title: "Cabin", Text: "第8集 “Cabin”【生图建议】舱内空镜，窗外冷光"},
		{Kind: "prop", Title: "Dark matter gold watch", Text: "原文补充 · 物主待核对 “Dark matter gold watch”。待补参考。"},
	}
	ops := draftCardOperations(cards, nil, command)
	require.NoError(t, canvasdomain.ValidateWireOperations(ops))
	result, err := canvasdomain.ApplyOperations(doc, ops)
	require.NoError(t, err)
	delivery := draftDelivery{CommandID: command, CanvasID: doc.ID}
	for i, card := range cards {
		n := result.Document.Nodes[i]
		require.Equal(t, canvasdomain.NodeTypeImage, n.NodeType)
		require.Nil(t, n.Config.Text)
		require.NotNil(t, n.Config.Draft)
		require.Equal(t, "GENERATE", n.Config.Editor.Parameters.Mode)
		compiled, err := n.Config.Draft.Composer.Compile()
		require.NoError(t, err)
		evidence, body, ok := strings.Cut(card.Text, "【生图建议】")
		if ok {
			require.Equal(t, body, compiled.Prompt)
		} else {
			require.Contains(t, compiled.Prompt, card.Title)
			require.NotContains(t, compiled.Prompt, "待核对")
			require.Contains(t, compiled.Prompt, "表冠")
			require.Contains(t, compiled.Prompt, "金色")
			require.Contains(t, compiled.Prompt, "表盘")
		}
		delivery.Nodes = append(delivery.Nodes, draftNodeReceipt{NodeID: n.ID, Kind: card.Kind, Position: i, Title: card.Title})
		item, err := candidateFromDelivery(delivery, i, n)
		require.NoError(t, err)
		require.Equal(t, evidence, item.Description)
		changed := prompt.NewTextDraft("手工修改")
		n.Config.Draft = &canvasdomain.Draft{Composer: &changed}
		edited, err := candidateFromDelivery(delivery, i, n)
		require.NoError(t, err)
		require.NotEqual(t, item.Source.Digest, edited.Source.Digest)
		require.Equal(t, item.Description, edited.Description)
	}
}
