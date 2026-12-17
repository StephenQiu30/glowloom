package agent

import (
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"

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
