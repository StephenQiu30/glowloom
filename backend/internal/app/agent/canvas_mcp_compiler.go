package agent

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

const (
	canvasMCPMaxSceneNodes  = 60
	canvasMCPMaxSceneOps    = 100
	canvasMCPMaxInspectList = 200
	canvasMCPGroupPadding   = 48.0
	canvasMCPGroupHeader    = 56.0
	canvasMCPGapX           = 48.0
	canvasMCPGapY           = 48.0
	canvasMCPFlowLayerGap   = 100.0
	canvasMCPAnchorGap      = 120.0
)

var (
	canvasRefPattern      = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,48}$`)
	stickyNoteColors      = []string{"neutral", "cyan", "indigo", "purple", "orange", "yellow"}
	stickyNoteFontSizes   = []string{"auto", "small", "body", "title", "large"}
	sceneAllowedNodeKinds = []string{"text", "sticky_note", "group", "image", "video", "audio"}
)

type canvasValidationIssue struct {
	Path    string `json:"path"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

type canvasValidationReport struct {
	OK       bool                    `json:"ok"`
	Code     string                  `json:"code"`
	Errors   []canvasValidationIssue `json:"errors,omitempty"`
	Warnings []canvasValidationIssue `json:"warnings,omitempty"`
}

type canvasBounds struct {
	MinX  float64 `json:"min_x"`
	MinY  float64 `json:"min_y"`
	MaxX  float64 `json:"max_x"`
	MaxY  float64 `json:"max_y"`
	Empty bool    `json:"empty"`
}

type canvasSceneNodeSpec struct {
	Ref          string   `json:"ref"`
	Kind         string   `json:"kind"`
	Title        string   `json:"title"`
	Text         string   `json:"text,omitempty"`
	Format       string   `json:"format,omitempty"`
	Color        string   `json:"color,omitempty"`
	FontSize     string   `json:"font_size,omitempty"`
	MediaAssetID string   `json:"media_asset_id,omitempty"`
	ParentRef    string   `json:"parent_ref,omitempty"`
	X            *float64 `json:"x,omitempty"`
	Y            *float64 `json:"y,omitempty"`
	Width        *float64 `json:"width,omitempty"`
	Height       *float64 `json:"height,omitempty"`
}

type canvasSceneEdgeSpec struct {
	From string `json:"from"`
	To   string `json:"to"`
}

type canvasCreateSceneInput struct {
	CanvasID         *uuid.UUID            `json:"canvas_id,omitempty"`
	OperationID      string                `json:"operation_id,omitempty"`
	ExpectedRevision *int64                `json:"expected_revision,omitempty"`
	Placement        string                `json:"placement,omitempty"`
	Layout           string                `json:"layout,omitempty"`
	Columns          int                   `json:"columns,omitempty"`
	Nodes            []canvasSceneNodeSpec `json:"nodes"`
	Edges            []canvasSceneEdgeSpec `json:"edges,omitempty"`
}

type canvasCreatedNodeReceipt struct {
	Ref      string     `json:"ref"`
	NodeID   uuid.UUID  `json:"node_id"`
	Kind     string     `json:"kind"`
	Title    string     `json:"title"`
	ParentID *uuid.UUID `json:"parent_id,omitempty"`
	X        float64    `json:"x"`
	Y        float64    `json:"y"`
	Width    float64    `json:"width"`
	Height   float64    `json:"height"`
}

type canvasCreatedEdgeReceipt struct {
	EdgeID       uuid.UUID `json:"edge_id"`
	SourceNodeID uuid.UUID `json:"source_node_id"`
	TargetNodeID uuid.UUID `json:"target_node_id"`
}

type compiledCanvasScene struct {
	Operations   []canvasdomain.Operation
	CreatedNodes []canvasCreatedNodeReceipt
	CreatedEdges []canvasCreatedEdgeReceipt
	Bounds       canvasBounds
	Warnings     []canvasValidationIssue
}

type canvasPatchNodeSpec struct {
	NodeID        uuid.UUID `json:"node_id"`
	Title         *string   `json:"title,omitempty"`
	Text          *string   `json:"text,omitempty"`
	Format        *string   `json:"format,omitempty"`
	Color         *string   `json:"color,omitempty"`
	FontSize      *string   `json:"font_size,omitempty"`
	X             *float64  `json:"x,omitempty"`
	Y             *float64  `json:"y,omitempty"`
	Width         *float64  `json:"width,omitempty"`
	Height        *float64  `json:"height,omitempty"`
	ParentID      *string   `json:"parent_id,omitempty"`
	ClearParentID bool      `json:"clear_parent_id,omitempty"`
}

type canvasPatchNodesInput struct {
	CanvasID         *uuid.UUID            `json:"canvas_id,omitempty"`
	OperationID      string                `json:"operation_id,omitempty"`
	ExpectedRevision int64                 `json:"expected_revision"`
	Updates          []canvasPatchNodeSpec `json:"updates,omitempty"`
	AddEdges         []canvasSceneEdgeSpec `json:"add_edges,omitempty"`
	RemoveEdgeIDs    []uuid.UUID           `json:"remove_edge_ids,omitempty"`
}

type canvasDeleteElementsInput struct {
	CanvasID         *uuid.UUID  `json:"canvas_id,omitempty"`
	OperationID      string      `json:"operation_id,omitempty"`
	ExpectedRevision int64       `json:"expected_revision"`
	NodeIDs          []uuid.UUID `json:"node_ids,omitempty"`
	EdgeIDs          []uuid.UUID `json:"edge_ids,omitempty"`
}

type mediaAssetVerifier func(assetID uuid.UUID, expectedKind string) error

func canvasSceneNodeID(commandID uuid.UUID, ref string) uuid.UUID {
	return uuid.NewSHA1(commandID, []byte("node:"+ref))
}

func canvasSceneEdgeID(commandID, fromID, toID uuid.UUID) uuid.UUID {
	return uuid.NewSHA1(commandID, []byte("edge:"+fromID.String()+"->"+toID.String()))
}

func defaultNodeSize(kind, text string) (float64, float64) {
	switch kind {
	case canvasdomain.NodeTypeStickyNote:
		return 260, 220
	case canvasdomain.NodeTypeGroup:
		return 480, 320
	case canvasdomain.NodeTypeImage, canvasdomain.NodeTypeVideo, canvasdomain.NodeTypeAudio:
		return 360, 260
	default:
		runes := utf8.RuneCountInString(strings.TrimSpace(text))
		lines := strings.Count(text, "\n") + 1
		estHeight := math.Max(220, float64(lines)*24+float64(runes)/28*22+96)
		if estHeight > 560 {
			estHeight = 560
		}
		return 380, math.Round(estHeight)
	}
}

func effectiveNodeSize(node canvasdomain.Node) (float64, float64) {
	dw, dh := defaultNodeSize(node.NodeType, "")
	w, h := dw, dh
	if node.Width != nil && *node.Width > 0 {
		w = *node.Width
	}
	if node.Height != nil && *node.Height > 0 {
		h = *node.Height
	}
	return w, h
}

func computeDocumentBounds(nodes []canvasdomain.Node) canvasBounds {
	if len(nodes) == 0 {
		return canvasBounds{Empty: true}
	}
	b := canvasBounds{
		MinX: math.Inf(1),
		MinY: math.Inf(1),
		MaxX: math.Inf(-1),
		MaxY: math.Inf(-1),
	}
	for _, n := range nodes {
		w, h := effectiveNodeSize(n)
		b.MinX = math.Min(b.MinX, n.X)
		b.MinY = math.Min(b.MinY, n.Y)
		b.MaxX = math.Max(b.MaxX, n.X+w)
		b.MaxY = math.Max(b.MaxY, n.Y+h)
	}
	return b
}

func stickyNoteDocumentJSON(text string) json.RawMessage {
	type textSpan struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	type paragraph struct {
		Type    string     `json:"type"`
		Content []textSpan `json:"content,omitempty"`
	}
	type docNode struct {
		Type    string      `json:"type"`
		Content []paragraph `json:"content"`
	}
	type richDoc struct {
		SchemaVersion int     `json:"schemaVersion"`
		Content       docNode `json:"content"`
	}
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	paragraphs := make([]paragraph, 0, len(lines))
	for _, line := range lines {
		if line == "" {
			paragraphs = append(paragraphs, paragraph{Type: "paragraph"})
		} else {
			paragraphs = append(paragraphs, paragraph{
				Type:    "paragraph",
				Content: []textSpan{{Type: "text", Text: line}},
			})
		}
	}
	if len(paragraphs) == 0 {
		paragraphs = []paragraph{{Type: "paragraph"}}
	}
	raw, _ := json.Marshal(richDoc{
		SchemaVersion: 1,
		Content: docNode{
			Type:    "doc",
			Content: paragraphs,
		},
	})
	return raw
}

func buildStickyNoteEditorConfig(text, color, fontSize string) *canvasdomain.EditorConfig {
	if color == "" {
		color = "yellow"
	}
	if fontSize == "" {
		fontSize = "auto"
	}
	colorRaw, _ := json.Marshal(color)
	fontRaw, _ := json.Marshal(fontSize)
	cfg := &canvasdomain.EditorConfig{
		SchemaVersion: 1,
		Parameters: &canvasdomain.EditorParameters{
			Mode: "MANUAL",
			Values: map[string]json.RawMessage{
				"color":    colorRaw,
				"fontSize": fontRaw,
			},
		},
	}
	if strings.TrimSpace(text) != "" {
		cfg.Document = stickyNoteDocumentJSON(text)
	}
	return cfg
}

func extractNodeTextPreview(node canvasdomain.Node, maxRunes int) string {
	var raw string
	switch {
	case node.Config.Text != nil:
		raw = *node.Config.Text
	case node.NodeType == canvasdomain.NodeTypeText && node.Config.Composer != nil:
		raw = promptText(node.Config.Composer.Document)
	case node.NodeType == canvasdomain.NodeTypeStickyNote && node.Config.Editor != nil && len(node.Config.Editor.Document) > 0:
		var doc struct {
			Content struct {
				Content []struct {
					Content []struct {
						Text string `json:"text"`
					} `json:"content"`
				} `json:"content"`
			} `json:"content"`
		}
		if json.Unmarshal(node.Config.Editor.Document, &doc) == nil {
			lines := make([]string, 0, len(doc.Content.Content))
			for _, p := range doc.Content.Content {
				var b strings.Builder
				for _, span := range p.Content {
					b.WriteString(span.Text)
				}
				lines = append(lines, b.String())
			}
			raw = strings.Join(lines, "\n")
		}
	}
	raw = strings.TrimSpace(raw)
	if maxRunes <= 0 || utf8.RuneCountInString(raw) <= maxRunes {
		return raw
	}
	runes := []rune(raw)
	return string(runes[:maxRunes]) + "…"
}

func compileCanvasCreateScene(
	doc canvasdomain.Document,
	input canvasCreateSceneInput,
	commandID uuid.UUID,
	verifyMedia mediaAssetVerifier,
) (compiledCanvasScene, *canvasValidationReport) {
	var errorsList []canvasValidationIssue
	var warningsList []canvasValidationIssue

	addErr := func(path, code, msg string) {
		errorsList = append(errorsList, canvasValidationIssue{Path: path, Code: code, Message: msg})
	}
	addWarn := func(path, code, msg string) {
		warningsList = append(warningsList, canvasValidationIssue{Path: path, Code: code, Message: msg})
	}

	if len(input.Nodes) == 0 {
		addErr("nodes", "nodes_required", "至少需要声明 1 个节点。")
	}
	if len(input.Nodes) > canvasMCPMaxSceneNodes {
		addErr("nodes", "nodes_limit_exceeded", fmt.Sprintf("单次最多创建 %d 个节点，当前传入 %d 个。", canvasMCPMaxSceneNodes, len(input.Nodes)))
	}
	if len(input.Nodes)+len(input.Edges) > canvasMCPMaxSceneOps {
		addErr("nodes", "operation_limit_exceeded", fmt.Sprintf("单次节点数 + 连线数不能超过 %d（当前 %d），请分批调用。", canvasMCPMaxSceneOps, len(input.Nodes)+len(input.Edges)))
	}
	if len(doc.Nodes)+len(input.Nodes) > 2000 {
		addErr("nodes", "canvas_node_limit", "超出画布总节点上限（2000）。")
	}
	if len(doc.Edges)+len(input.Edges) > 4000 {
		addErr("edges", "canvas_edge_limit", "超出画布总连线上限（4000）。")
	}

	placement := strings.TrimSpace(input.Placement)
	if placement == "" {
		placement = "auto_right"
	}
	if !slices.Contains([]string{"auto_right", "auto_below", "origin"}, placement) {
		addErr("placement", "invalid_placement", "placement 仅支持 auto_right、auto_below 或 origin。")
	}
	layout := strings.TrimSpace(input.Layout)
	if layout == "" {
		layout = "grid"
	}
	if !slices.Contains([]string{"grid", "flow_horizontal", "flow_vertical", "manual"}, layout) {
		addErr("layout", "invalid_layout", "layout 仅支持 grid、flow_horizontal、flow_vertical 或 manual。")
	}
	columns := input.Columns
	if columns == 0 {
		columns = 3
	}
	if columns < 1 || columns > 6 {
		addErr("columns", "invalid_columns", "columns 取值范围应为 1~6。")
	}

	existingByID := make(map[uuid.UUID]canvasdomain.Node, len(doc.Nodes))
	maxZ := int32(0)
	for _, n := range doc.Nodes {
		existingByID[n.ID] = n
		if n.ZIndex > maxZ {
			maxZ = n.ZIndex
		}
	}

	refToIndex := make(map[string]int, len(input.Nodes))
	refToID := make(map[string]uuid.UUID, len(input.Nodes))
	refToKind := make(map[string]string, len(input.Nodes))
	mediaIDs := make(map[int]uuid.UUID)

	for i, spec := range input.Nodes {
		path := fmt.Sprintf("nodes[%d]", i)
		if !canvasRefPattern.MatchString(spec.Ref) {
			addErr(path+".ref", "invalid_ref", "ref 仅支持字母、数字、下划线和连字符（1~48 字符）。")
		} else if _, dup := refToIndex[spec.Ref]; dup {
			addErr(path+".ref", "duplicate_ref", fmt.Sprintf("ref %q 在本批节点中重复。", spec.Ref))
		} else {
			refToIndex[spec.Ref] = i
			refToID[spec.Ref] = canvasSceneNodeID(commandID, spec.Ref)
			refToKind[spec.Ref] = spec.Kind
		}

		if !slices.Contains(sceneAllowedNodeKinds, spec.Kind) {
			addErr(path+".kind", "unsupported_node_kind", fmt.Sprintf("不支持的节点类型 %q，可用类型：%s。", spec.Kind, strings.Join(sceneAllowedNodeKinds, ", ")))
		}
		title := strings.TrimSpace(spec.Title)
		if title == "" || utf8.RuneCountInString(title) > 128 {
			addErr(path+".title", "invalid_title", "title 必填且长度须在 1~128 字符以内。")
		}
		if spec.Width != nil && (*spec.Width < 120 || *spec.Width > 2000) {
			addErr(path+".width", "invalid_width", "width 必须在 120~2000 之间。")
		}
		if spec.Height != nil && (*spec.Height < 80 || *spec.Height > 2000) {
			addErr(path+".height", "invalid_height", "height 必须在 80~2000 之间。")
		}
		if layout == "manual" && (spec.X == nil || spec.Y == nil) {
			addErr(path, "manual_coordinates_required", "layout=manual 时每个节点必须提供 x 和 y。")
		}

		switch spec.Kind {
		case canvasdomain.NodeTypeText:
			switch {
			case strings.TrimSpace(spec.Text) == "":
				addErr(path+".text", "text_required", "text 节点必须提供非空 text 正文。")
			case utf8.RuneCountInString(spec.Text) > 10000:
				addErr(path+".text", "text_too_long", "text 节点正文不能超过 10000 字符。")
			case utf8.RuneCountInString(spec.Text) > 1200:
				addWarn(path+".text", "long_card_text", "单张卡片超过 1200 字，建议拆分为多张卡片以提升画布可读性。")
			}
			if spec.Format != "" && spec.Format != "markdown" && spec.Format != "plain" {
				addErr(path+".format", "invalid_format", "format 仅支持 markdown 或 plain。")
			}
		case canvasdomain.NodeTypeStickyNote:
			if utf8.RuneCountInString(spec.Text) > 2000 {
				addErr(path+".text", "sticky_note_too_long", "sticky_note 正文不能超过 2000 字符。")
			}
			if spec.Color != "" && !slices.Contains(stickyNoteColors, spec.Color) {
				addErr(path+".color", "invalid_sticky_color", fmt.Sprintf("便签颜色仅支持：%s。", strings.Join(stickyNoteColors, ", ")))
			}
			if spec.FontSize != "" && !slices.Contains(stickyNoteFontSizes, spec.FontSize) {
				addErr(path+".font_size", "invalid_font_size", fmt.Sprintf("便签字号仅支持：%s。", strings.Join(stickyNoteFontSizes, ", ")))
			}
		case canvasdomain.NodeTypeGroup:
			if strings.TrimSpace(spec.Text) != "" {
				addWarn(path+".text", "group_text_ignored", "group 分组容器仅展示 title，不展示 text 正文。")
			}
		case canvasdomain.NodeTypeImage, canvasdomain.NodeTypeVideo, canvasdomain.NodeTypeAudio:
			assetID, err := uuid.Parse(strings.TrimSpace(spec.MediaAssetID))
			switch {
			case err != nil || assetID == uuid.Nil:
				addErr(path+".media_asset_id", "media_asset_id_required", "媒体节点必须提供当前项目正式的 UUID 格式 media_asset_id（可先调用 media_list 查询）。")
			case verifyMedia != nil:
				if err := verifyMedia(assetID, spec.Kind); err != nil {
					addErr(path+".media_asset_id", "media_asset_not_found", fmt.Sprintf("媒体资产 %s 不可用或类型不匹配 %s：%v", assetID, spec.Kind, err))
				} else {
					mediaIDs[i] = assetID
				}
			default:
				mediaIDs[i] = assetID
			}
		}
	}

	// Resolve and validate parent_ref (new group ref OR existing group UUID)
	parentOf := make(map[int]*uuid.UUID, len(input.Nodes))
	parentRefIdx := make(map[int]int, len(input.Nodes))
	for i, spec := range input.Nodes {
		parentRefIdx[i] = -1
		if strings.TrimSpace(spec.ParentRef) == "" {
			continue
		}
		path := fmt.Sprintf("nodes[%d].parent_ref", i)
		if pIdx, ok := refToIndex[spec.ParentRef]; ok {
			if input.Nodes[pIdx].Kind != canvasdomain.NodeTypeGroup {
				addErr(path, "parent_not_group", fmt.Sprintf("parent_ref %q 指向的节点类型为 %s，必须指向 group 分组容器。", spec.ParentRef, input.Nodes[pIdx].Kind))
				continue
			}
			if pIdx == i {
				addErr(path, "parent_cycle", "节点不能将自己设为父分组。")
				continue
			}
			pid := refToID[spec.ParentRef]
			parentOf[i] = &pid
			parentRefIdx[i] = pIdx
		} else if existingID, err := uuid.Parse(spec.ParentRef); err == nil {
			existing, ok := existingByID[existingID]
			if !ok {
				addErr(path, "parent_not_found", fmt.Sprintf("未找到 parent_ref 对应的已有节点 %s。", spec.ParentRef))
				continue
			}
			if existing.NodeType != canvasdomain.NodeTypeGroup {
				addErr(path, "parent_not_group", fmt.Sprintf("已有节点 %s 类型为 %s，不能作为父分组。", spec.ParentRef, existing.NodeType))
				continue
			}
			pid := existingID
			parentOf[i] = &pid
		} else {
			addErr(path, "parent_not_found", fmt.Sprintf("parent_ref %q 既不在本批 nodes 中，也不是已有 group 的 UUID。", spec.ParentRef))
		}
	}

	// Cycle check among newly created groups
	visitState := make([]uint8, len(input.Nodes))
	var checkCycle func(idx int) bool
	checkCycle = func(idx int) bool {
		if visitState[idx] == 1 {
			return true
		}
		if visitState[idx] == 2 {
			return false
		}
		visitState[idx] = 1
		if p := parentRefIdx[idx]; p >= 0 {
			if checkCycle(p) {
				return true
			}
		}
		visitState[idx] = 2
		return false
	}
	for i := range input.Nodes {
		if checkCycle(i) {
			addErr(fmt.Sprintf("nodes[%d].parent_ref", i), "parent_cycle", "检测到分组嵌套循环，请修正 parent_ref。")
		}
	}

	// Validate edges
	resolveEndpoint := func(token string) (uuid.UUID, string, bool) {
		if id, ok := refToID[token]; ok {
			return id, refToKind[token], true
		}
		if existingID, err := uuid.Parse(token); err == nil {
			if existing, ok := existingByID[existingID]; ok {
				return existing.ID, existing.NodeType, true
			}
		}
		return uuid.Nil, "", false
	}

	existingEdgePairs := make(map[string]bool, len(doc.Edges))
	for _, e := range doc.Edges {
		if len(e.Binding) == 0 {
			existingEdgePairs[e.SourceNodeID.String()+"->"+e.TargetNodeID.String()] = true
		}
	}
	seenEdgePairs := make(map[string]bool, len(input.Edges))
	type resolvedEdge struct {
		fromID uuid.UUID
		toID   uuid.UUID
		fromIx int
		toIx   int
	}
	resolvedEdges := make([]resolvedEdge, 0, len(input.Edges))
	for i, edge := range input.Edges {
		path := fmt.Sprintf("edges[%d]", i)
		fromID, fromKind, fromOK := resolveEndpoint(edge.From)
		toID, toKind, toOK := resolveEndpoint(edge.To)
		if !fromOK {
			addErr(path+".from", "edge_endpoint_not_found", fmt.Sprintf("连线起点 %q 不存在。", edge.From))
		}
		if !toOK {
			addErr(path+".to", "edge_endpoint_not_found", fmt.Sprintf("连线终点 %q 不存在。", edge.To))
		}
		if !fromOK || !toOK {
			continue
		}
		if fromID == toID {
			addErr(path, "edge_self_loop", "节点不能连接到自身。")
			continue
		}
		if fromKind == canvasdomain.NodeTypeStickyNote || toKind == canvasdomain.NodeTypeStickyNote {
			addErr(path, "sticky_note_cannot_connect", "便签节点（sticky_note）不支持连线；如需带连线的卡片请改用 kind='text'。")
			continue
		}
		pair := fromID.String() + "->" + toID.String()
		if seenEdgePairs[pair] || existingEdgePairs[pair] {
			addErr(path, "duplicate_edge", fmt.Sprintf("连线 %s -> %s 已存在或重复。", edge.From, edge.To))
			continue
		}
		seenEdgePairs[pair] = true
		fromIx, okF := refToIndex[edge.From]
		if !okF {
			fromIx = -1
		}
		toIx, okT := refToIndex[edge.To]
		if !okT {
			toIx = -1
		}
		resolvedEdges = append(resolvedEdges, resolvedEdge{fromID: fromID, toID: toID, fromIx: fromIx, toIx: toIx})
	}

	if len(errorsList) > 0 {
		return compiledCanvasScene{}, &canvasValidationReport{
			OK:       false,
			Code:     "scene_validation_failed",
			Errors:   errorsList,
			Warnings: warningsList,
		}
	}

	// Compute base anchor relative to existing canvas document
	existingBounds := computeDocumentBounds(doc.Nodes)
	anchorX, anchorY := 80.0, 80.0
	if !existingBounds.Empty {
		switch placement {
		case "auto_right":
			anchorX = math.Round(existingBounds.MaxX + canvasMCPAnchorGap)
			anchorY = math.Round(existingBounds.MinY)
		case "auto_below":
			anchorX = math.Round(existingBounds.MinX)
			anchorY = math.Round(existingBounds.MaxY + canvasMCPAnchorGap)
		}
	}

	// Compute node boxes (x, y, w, h)
	type box struct{ x, y, w, h float64 }
	boxes := make([]box, len(input.Nodes))
	for i, spec := range input.Nodes {
		dw, dh := defaultNodeSize(spec.Kind, spec.Text)
		w, h := dw, dh
		if spec.Width != nil {
			w = *spec.Width
		}
		if spec.Height != nil {
			h = *spec.Height
		}
		boxes[i] = box{w: w, h: h}
	}

	if layout == "manual" {
		for i, spec := range input.Nodes {
			boxes[i].x = *spec.X
			boxes[i].y = *spec.Y
		}
		// Simple AABB overlap warning for non-group siblings
		for i := 0; i < len(boxes); i++ {
			if input.Nodes[i].Kind == canvasdomain.NodeTypeGroup {
				continue
			}
			for j := i + 1; j < len(boxes); j++ {
				if input.Nodes[j].Kind == canvasdomain.NodeTypeGroup {
					continue
				}
				a, b := boxes[i], boxes[j]
				if a.x < b.x+b.w && a.x+a.w > b.x && a.y < b.y+b.h && a.y+a.h > b.y {
					addWarn(fmt.Sprintf("nodes[%d]", j), "manual_overlap_detected", fmt.Sprintf("手动坐标导致 %q 与 %q 存在重叠，建议改用自动布局或拉开间距。", input.Nodes[i].Ref, input.Nodes[j].Ref))
				}
			}
		}
	} else {
		// Group-aware bottom-up layout:
		// 1. Build children lists for new groups
		childrenOf := make(map[int][]int)
		topLevel := make([]int, 0)
		for i := range input.Nodes {
			if p := parentRefIdx[i]; p >= 0 {
				childrenOf[p] = append(childrenOf[p], i)
			} else {
				topLevel = append(topLevel, i)
			}
		}

		// Collect directed edges among a specific subset of indices
		subsetEdges := func(members []int) map[int][]int {
			inSet := make(map[int]bool, len(members))
			for _, m := range members {
				inSet[m] = true
			}
			adj := make(map[int][]int)
			for _, e := range resolvedEdges {
				if e.fromIx >= 0 && e.toIx >= 0 && inSet[e.fromIx] && inSet[e.toIx] && e.fromIx != e.toIx {
					adj[e.fromIx] = append(adj[e.fromIx], e.toIx)
				}
			}
			return adj
		}

		// Layout a sibling set relative to (0, 0), returning bounding (width, height)
		var layoutSet func(members []int) (float64, float64)
		shiftSubtree := func(idx int, dx, dy float64) {
			var dfs func(int)
			dfs = func(cur int) {
				boxes[cur].x += dx
				boxes[cur].y += dy
				for _, ch := range childrenOf[cur] {
					dfs(ch)
				}
			}
			dfs(idx)
		}

		layoutSet = func(members []int) (float64, float64) {
			if len(members) == 0 {
				return 0, 0
			}
			// Recursively layout any child groups first so their (w, h) are accurate
			for _, idx := range members {
				if len(childrenOf[idx]) > 0 {
					cw, ch := layoutSet(childrenOf[idx])
					boxes[idx].w = math.Max(boxes[idx].w, cw+canvasMCPGroupPadding*2)
					boxes[idx].h = math.Max(boxes[idx].h, ch+canvasMCPGroupPadding+canvasMCPGroupHeader)
					// Shift children into group interior relative to group (0,0)
					for _, ch := range childrenOf[idx] {
						shiftSubtree(ch, canvasMCPGroupPadding, canvasMCPGroupHeader)
					}
				}
			}

			if layout == "flow_horizontal" || layout == "flow_vertical" {
				adj := subsetEdges(members)
				indeg := make(map[int]int, len(members))
				for _, m := range members {
					indeg[m] = 0
				}
				for _, targets := range adj {
					for _, t := range targets {
						indeg[t]++
					}
				}
				// Kahn topological layering with cycle fallback
				layerOf := make(map[int]int, len(members))
				placed := make(map[int]bool, len(members))
				var layers [][]int
				for len(placed) < len(members) {
					var current []int
					for _, m := range members {
						if !placed[m] && indeg[m] == 0 {
							current = append(current, m)
						}
					}
					if len(current) == 0 {
						// Break cycle deterministically by picking first unplaced member
						for _, m := range members {
							if !placed[m] {
								current = []int{m}
								break
							}
						}
					}
					layerIdx := len(layers)
					layers = append(layers, current)
					for _, m := range current {
						placed[m] = true
						layerOf[m] = layerIdx
					}
					for _, m := range current {
						for _, nxt := range adj[m] {
							indeg[nxt]--
						}
					}
				}
				_ = layerOf

				if layout == "flow_horizontal" {
					curX := 0.0
					maxH := 0.0
					for _, layer := range layers {
						layerW := 0.0
						curY := 0.0
						for _, idx := range layer {
							shiftSubtree(idx, curX-boxes[idx].x, curY-boxes[idx].y)
							curY += boxes[idx].h + canvasMCPGapY
							layerW = math.Max(layerW, boxes[idx].w)
						}
						if curY > 0 {
							maxH = math.Max(maxH, curY-canvasMCPGapY)
						}
						curX += layerW + canvasMCPFlowLayerGap
					}
					totalW := math.Max(0, curX-canvasMCPFlowLayerGap)
					return totalW, maxH
				}
				// flow_vertical
				curY := 0.0
				maxW := 0.0
				for _, layer := range layers {
					layerH := 0.0
					curX := 0.0
					for _, idx := range layer {
						shiftSubtree(idx, curX-boxes[idx].x, curY-boxes[idx].y)
						curX += boxes[idx].w + canvasMCPGapX
						layerH = math.Max(layerH, boxes[idx].h)
					}
					if curX > 0 {
						maxW = math.Max(maxW, curX-canvasMCPGapX)
					}
					curY += layerH + canvasMCPFlowLayerGap
				}
				totalH := math.Max(0, curY-canvasMCPFlowLayerGap)
				return maxW, totalH
			}

			// Default: grid layout respecting per-row max height
			cols := columns
			if len(members) < cols {
				cols = len(members)
			}
			curY := 0.0
			maxW := 0.0
			for start := 0; start < len(members); start += cols {
				end := min(start+cols, len(members))
				row := members[start:end]
				curX := 0.0
				rowH := 0.0
				for _, idx := range row {
					shiftSubtree(idx, curX-boxes[idx].x, curY-boxes[idx].y)
					curX += boxes[idx].w + canvasMCPGapX
					rowH = math.Max(rowH, boxes[idx].h)
				}
				if curX > 0 {
					maxW = math.Max(maxW, curX-canvasMCPGapX)
				}
				curY += rowH + canvasMCPGapY
			}
			totalH := math.Max(0, curY-canvasMCPGapY)
			return maxW, totalH
		}

		layoutSet(topLevel)
		for _, idx := range topLevel {
			// If attached to an existing canvas group, place inside that group's area; otherwise use anchor.
			if pID := parentOf[idx]; pID != nil {
				if existingParent, ok := existingByID[*pID]; ok {
					shiftSubtree(idx, existingParent.X+canvasMCPGroupPadding, existingParent.Y+canvasMCPGroupHeader)
					continue
				}
			}
			shiftSubtree(idx, anchorX, anchorY)
		}
	}

	// Ensure groups are emitted before their children so validParents holds incrementally and z_index orders cleanly
	orderedIndices := make([]int, 0, len(input.Nodes))
	emitted := make([]bool, len(input.Nodes))
	var emitOrder func(int)
	emitOrder = func(idx int) {
		if emitted[idx] {
			return
		}
		if p := parentRefIdx[idx]; p >= 0 {
			emitOrder(p)
		}
		emitted[idx] = true
		orderedIndices = append(orderedIndices, idx)
	}
	for i := range input.Nodes {
		emitOrder(i)
	}

	ops := make([]canvasdomain.Operation, 0, len(input.Nodes)+len(resolvedEdges))
	receipts := make([]canvasCreatedNodeReceipt, 0, len(input.Nodes))
	sceneBounds := canvasBounds{MinX: math.Inf(1), MinY: math.Inf(1), MaxX: math.Inf(-1), MaxY: math.Inf(-1)}

	for orderPos, idx := range orderedIndices {
		spec := input.Nodes[idx]
		b := boxes[idx]
		w, h := math.Round(b.w), math.Round(b.h)
		x, y := math.Round(b.x), math.Round(b.y)
		nodeID := refToID[spec.Ref]
		zIndex := maxZ + int32(orderPos+1)

		node := canvasdomain.Node{
			ID:       nodeID,
			Title:    strings.TrimSpace(spec.Title),
			NodeType: spec.Kind,
			X:        x,
			Y:        y,
			Width:    &w,
			Height:   &h,
			ParentID: parentOf[idx],
			ZIndex:   zIndex,
		}

		switch spec.Kind {
		case canvasdomain.NodeTypeText:
			node.NodeAction = canvasdomain.NodeActionResource
			text := spec.Text
			format := spec.Format
			if format == "" {
				format = "markdown"
			}
			node.Config = canvasdomain.NodeConfig{
				Text:          &text,
				Format:        format,
				FormatVersion: 1,
			}
		case canvasdomain.NodeTypeStickyNote:
			node.NodeAction = canvasdomain.NodeActionTool
			node.Config = canvasdomain.NodeConfig{
				Editor: buildStickyNoteEditorConfig(spec.Text, spec.Color, spec.FontSize),
			}
		case canvasdomain.NodeTypeGroup:
			node.NodeAction = canvasdomain.NodeActionResource
			collapsed := false
			node.Config = canvasdomain.NodeConfig{
				Collapsed: &collapsed,
			}
		case canvasdomain.NodeTypeImage, canvasdomain.NodeTypeVideo, canvasdomain.NodeTypeAudio:
			node.NodeAction = canvasdomain.NodeActionResource
			assetID := mediaIDs[idx]
			node.RefType = canvasdomain.RefTypeMediaAsset
			node.RefID = &assetID
		}

		ops = append(ops, canvasdomain.Operation{
			Type: canvasdomain.OperationCreateNode,
			Node: &node,
		})
		receipts = append(receipts, canvasCreatedNodeReceipt{
			Ref:      spec.Ref,
			NodeID:   nodeID,
			Kind:     spec.Kind,
			Title:    node.Title,
			ParentID: node.ParentID,
			X:        x,
			Y:        y,
			Width:    w,
			Height:   h,
		})
		sceneBounds.MinX = math.Min(sceneBounds.MinX, x)
		sceneBounds.MinY = math.Min(sceneBounds.MinY, y)
		sceneBounds.MaxX = math.Max(sceneBounds.MaxX, x+w)
		sceneBounds.MaxY = math.Max(sceneBounds.MaxY, y+h)
	}

	edgeReceipts := make([]canvasCreatedEdgeReceipt, 0, len(resolvedEdges))
	for _, edge := range resolvedEdges {
		edgeID := canvasSceneEdgeID(commandID, edge.fromID, edge.toID)
		ops = append(ops, canvasdomain.Operation{
			Type: "connect",
			Edge: &canvasdomain.Edge{
				ID:           edgeID,
				EdgeType:     "annotation",
				SourceNodeID: edge.fromID,
				TargetNodeID: edge.toID,
			},
		})
		edgeReceipts = append(edgeReceipts, canvasCreatedEdgeReceipt{
			EdgeID:       edgeID,
			SourceNodeID: edge.fromID,
			TargetNodeID: edge.toID,
		})
	}

	// Pre-flight dry-run against Go domain ApplyOperations so invalid invariants return structured errors.
	if _, err := canvasdomain.ApplyOperations(doc, ops); err != nil {
		return compiledCanvasScene{}, &canvasValidationReport{
			OK:   false,
			Code: "domain_validation_failed",
			Errors: []canvasValidationIssue{{
				Path:    "scene",
				Code:    "domain_invariant_rejected",
				Message: fmt.Sprintf("画布领域校验未通过：%v", err),
			}},
			Warnings: warningsList,
		}
	}

	return compiledCanvasScene{
		Operations:   ops,
		CreatedNodes: receipts,
		CreatedEdges: edgeReceipts,
		Bounds:       sceneBounds,
		Warnings:     warningsList,
	}, nil
}

func compileCanvasPatchOperations(
	doc canvasdomain.Document,
	input canvasPatchNodesInput,
	commandID uuid.UUID,
) ([]canvasdomain.Operation, *canvasValidationReport) {
	var errorsList []canvasValidationIssue
	addErr := func(path, code, msg string) {
		errorsList = append(errorsList, canvasValidationIssue{Path: path, Code: code, Message: msg})
	}

	if len(input.Updates) == 0 && len(input.AddEdges) == 0 && len(input.RemoveEdgeIDs) == 0 {
		addErr("updates", "patch_empty", "至少需要提供 updates、add_edges 或 remove_edge_ids 中的一项。")
	}

	nodesByID := make(map[uuid.UUID]canvasdomain.Node, len(doc.Nodes))
	for _, n := range doc.Nodes {
		nodesByID[n.ID] = n
	}
	edgesByID := make(map[uuid.UUID]canvasdomain.Edge, len(doc.Edges))
	existingPairs := make(map[string]bool, len(doc.Edges))
	for _, e := range doc.Edges {
		edgesByID[e.ID] = e
		if len(e.Binding) == 0 {
			existingPairs[e.SourceNodeID.String()+"->"+e.TargetNodeID.String()] = true
		}
	}

	ops := make([]canvasdomain.Operation, 0, len(input.Updates)*2+len(input.AddEdges)+len(input.RemoveEdgeIDs))
	trueVal := true

	for i, upd := range input.Updates {
		path := fmt.Sprintf("updates[%d]", i)
		node, ok := nodesByID[upd.NodeID]
		if !ok {
			addErr(path+".node_id", "node_not_found", fmt.Sprintf("画布中不存在节点 %s。", upd.NodeID))
			continue
		}
		if upd.Title != nil {
			title := strings.TrimSpace(*upd.Title)
			if title == "" || utf8.RuneCountInString(title) > 128 {
				addErr(path+".title", "invalid_title", "title 不能为空且长度须在 1~128 字符以内。")
			} else {
				val, _ := json.Marshal(title)
				ops = append(ops, canvasdomain.Operation{
					Type:   "set",
					NodeID: node.ID,
					Path:   []string{"title"},
					Value:  val,
				})
			}
		}
		if upd.X != nil || upd.Y != nil {
			nx, ny := node.X, node.Y
			if upd.X != nil {
				nx = *upd.X
			}
			if upd.Y != nil {
				ny = *upd.Y
			}
			val, _ := json.Marshal(map[string]float64{"x": nx, "y": ny})
			ops = append(ops, canvasdomain.Operation{
				Type:   "set",
				NodeID: node.ID,
				Path:   []string{"position"},
				Value:  val,
			})
		}
		if upd.Width != nil || upd.Height != nil {
			ew, eh := effectiveNodeSize(node)
			if upd.Width != nil {
				ew = *upd.Width
			}
			if upd.Height != nil {
				eh = *upd.Height
			}
			val, _ := json.Marshal(map[string]float64{"width": ew, "height": eh})
			ops = append(ops, canvasdomain.Operation{
				Type:   "set",
				NodeID: node.ID,
				Path:   []string{"size"},
				Value:  val,
			})
		}
		if upd.ClearParentID {
			ops = append(ops, canvasdomain.Operation{
				Type:   "set",
				NodeID: node.ID,
				Path:   []string{"parent_id"},
				Value:  json.RawMessage("null"),
			})
		} else if upd.ParentID != nil {
			pid, err := uuid.Parse(strings.TrimSpace(*upd.ParentID))
			if err != nil || pid == uuid.Nil {
				addErr(path+".parent_id", "invalid_parent_id", "parent_id 必须是有效的 UUID。")
			} else if parent, exists := nodesByID[pid]; !exists || parent.NodeType != canvasdomain.NodeTypeGroup {
				addErr(path+".parent_id", "parent_not_group", "parent_id 必须指向当前画布中已有的 group 分组节点。")
			} else {
				val, _ := json.Marshal(pid)
				ops = append(ops, canvasdomain.Operation{
					Type:   "set",
					NodeID: node.ID,
					Path:   []string{"parent_id"},
					Value:  val,
				})
			}
		}

		if upd.Text != nil || upd.Format != nil || upd.Color != nil || upd.FontSize != nil {
			switch node.NodeType {
			case canvasdomain.NodeTypeText:
				if upd.Color != nil || upd.FontSize != nil {
					addErr(path, "sticky_fields_on_text", "color 与 font_size 仅适用于 sticky_note 节点。")
					continue
				}
				nextText := ""
				if node.Config.Text != nil {
					nextText = *node.Config.Text
				}
				if upd.Text != nil {
					nextText = *upd.Text
				}
				if utf8.RuneCountInString(nextText) > 10000 {
					addErr(path+".text", "text_too_long", "text 节点正文不能超过 10000 字符。")
					continue
				}
				nextFormat := node.Config.Format
				if upd.Format != nil {
					if *upd.Format != "markdown" && *upd.Format != "plain" {
						addErr(path+".format", "invalid_format", "format 仅支持 markdown 或 plain。")
						continue
					}
					nextFormat = *upd.Format
				}
				if nextFormat == "" {
					nextFormat = "markdown"
				}
				beforeGroup := map[string]any{}
				if node.Config.Text != nil {
					beforeGroup["text"] = *node.Config.Text
				}
				if node.Config.Composer != nil {
					beforeGroup["composer"] = node.Config.Composer
				}
				if node.Config.Format != "" {
					beforeGroup["format"] = node.Config.Format
				}
				if node.Config.FormatVersion != 0 {
					beforeGroup["format_version"] = node.Config.FormatVersion
				}
				if len(node.Config.RichText) > 0 {
					beforeGroup["rich_text"] = node.Config.RichText
				}
				expectedRaw, _ := json.Marshal(beforeGroup)
				afterRaw, _ := json.Marshal(map[string]any{
					"text":           nextText,
					"format":         nextFormat,
					"format_version": 1,
				})
				ops = append(ops, canvasdomain.Operation{
					Type:           "set",
					NodeID:         node.ID,
					Path:           []string{"config", "text_content"},
					ExpectedExists: &trueVal,
					Expected:       expectedRaw,
					Value:          afterRaw,
				})
			case canvasdomain.NodeTypeStickyNote:
				color := "yellow"
				fontSize := "auto"
				currentText := extractNodeTextPreview(node, 0)
				if node.Config.Editor != nil && node.Config.Editor.Parameters != nil {
					if raw, ok := node.Config.Editor.Parameters.Values["color"]; ok {
						_ = json.Unmarshal(raw, &color)
					}
					if raw, ok := node.Config.Editor.Parameters.Values["fontSize"]; ok {
						_ = json.Unmarshal(raw, &fontSize)
					}
				}
				if upd.Color != nil {
					if !slices.Contains(stickyNoteColors, *upd.Color) {
						addErr(path+".color", "invalid_sticky_color", fmt.Sprintf("便签颜色仅支持：%s。", strings.Join(stickyNoteColors, ", ")))
						continue
					}
					color = *upd.Color
				}
				if upd.FontSize != nil {
					if !slices.Contains(stickyNoteFontSizes, *upd.FontSize) {
						addErr(path+".font_size", "invalid_font_size", fmt.Sprintf("便签字号仅支持：%s。", strings.Join(stickyNoteFontSizes, ", ")))
						continue
					}
					fontSize = *upd.FontSize
				}
				if upd.Text != nil {
					if utf8.RuneCountInString(*upd.Text) > 2000 {
						addErr(path+".text", "sticky_note_too_long", "sticky_note 正文不能超过 2000 字符。")
						continue
					}
					currentText = *upd.Text
				}
				nextEditor := buildStickyNoteEditorConfig(currentText, color, fontSize)
				expectedExists := node.Config.Editor != nil
				var expectedRaw json.RawMessage
				if expectedExists {
					expectedRaw, _ = json.Marshal(node.Config.Editor)
				}
				afterRaw, _ := json.Marshal(nextEditor)
				ops = append(ops, canvasdomain.Operation{
					Type:           "set",
					NodeID:         node.ID,
					Path:           []string{"config", "editor"},
					ExpectedExists: &expectedExists,
					Expected:       expectedRaw,
					Value:          afterRaw,
				})
			default:
				addErr(path, "unsupported_content_patch", fmt.Sprintf("节点类型 %s 不支持文本或便签样式修改。", node.NodeType))
			}
		}
	}

	for i, edgeID := range input.RemoveEdgeIDs {
		if _, ok := edgesByID[edgeID]; !ok {
			addErr(fmt.Sprintf("remove_edge_ids[%d]", i), "edge_not_found", fmt.Sprintf("未找到连线 %s。", edgeID))
			continue
		}
		ops = append(ops, canvasdomain.Operation{
			Type:   "disconnect",
			NodeID: edgeID,
		})
	}

	for i, edge := range input.AddEdges {
		path := fmt.Sprintf("add_edges[%d]", i)
		fromID, errF := uuid.Parse(edge.From)
		toID, errT := uuid.Parse(edge.To)
		fromNode, okF := nodesByID[fromID]
		toNode, okT := nodesByID[toID]
		if errF != nil || !okF {
			addErr(path+".from", "edge_endpoint_not_found", fmt.Sprintf("连线起点 %q 不存在。", edge.From))
			continue
		}
		if errT != nil || !okT {
			addErr(path+".to", "edge_endpoint_not_found", fmt.Sprintf("连线终点 %q 不存在。", edge.To))
			continue
		}
		if fromID == toID {
			addErr(path, "edge_self_loop", "节点不能连接到自身。")
			continue
		}
		if fromNode.NodeType == canvasdomain.NodeTypeStickyNote || toNode.NodeType == canvasdomain.NodeTypeStickyNote {
			addErr(path, "sticky_note_cannot_connect", "便签节点（sticky_note）不支持连线。")
			continue
		}
		pair := fromID.String() + "->" + toID.String()
		if existingPairs[pair] {
			addErr(path, "duplicate_edge", fmt.Sprintf("连线 %s -> %s 已存在。", fromID, toID))
			continue
		}
		existingPairs[pair] = true
		ops = append(ops, canvasdomain.Operation{
			Type: "connect",
			Edge: &canvasdomain.Edge{
				ID:           canvasSceneEdgeID(commandID, fromID, toID),
				EdgeType:     "annotation",
				SourceNodeID: fromID,
				TargetNodeID: toID,
			},
		})
	}

	if len(ops) > canvasMCPMaxSceneOps {
		addErr("updates", "operation_limit_exceeded", fmt.Sprintf("单次增量修改生成的原子操作数不能超过 %d（当前 %d）。", canvasMCPMaxSceneOps, len(ops)))
	}
	if len(errorsList) > 0 {
		return nil, &canvasValidationReport{OK: false, Code: "patch_validation_failed", Errors: errorsList}
	}
	if _, err := canvasdomain.ApplyOperations(doc, ops); err != nil {
		return nil, &canvasValidationReport{
			OK:   false,
			Code: "domain_validation_failed",
			Errors: []canvasValidationIssue{{
				Path:    "patch",
				Code:    "domain_invariant_rejected",
				Message: fmt.Sprintf("增量修改校验未通过：%v", err),
			}},
		}
	}
	return ops, nil
}

func compileCanvasDeleteOperations(
	doc canvasdomain.Document,
	input canvasDeleteElementsInput,
) ([]canvasdomain.Operation, *canvasValidationReport) {
	var errorsList []canvasValidationIssue
	addErr := func(path, code, msg string) {
		errorsList = append(errorsList, canvasValidationIssue{Path: path, Code: code, Message: msg})
	}
	if len(input.NodeIDs) == 0 && len(input.EdgeIDs) == 0 {
		addErr("node_ids", "delete_empty", "至少需要提供 node_ids 或 edge_ids 中的一项。")
	}
	if len(input.NodeIDs)+len(input.EdgeIDs) > canvasMCPMaxSceneOps {
		addErr("node_ids", "operation_limit_exceeded", fmt.Sprintf("单次最多删除 %d 个元素。", canvasMCPMaxSceneOps))
	}
	nodesByID := make(map[uuid.UUID]bool, len(doc.Nodes))
	for _, n := range doc.Nodes {
		nodesByID[n.ID] = true
	}
	edgesByID := make(map[uuid.UUID]bool, len(doc.Edges))
	for _, e := range doc.Edges {
		edgesByID[e.ID] = true
	}
	ops := make([]canvasdomain.Operation, 0, len(input.EdgeIDs)+len(input.NodeIDs))
	seenEdge := make(map[uuid.UUID]bool)
	for i, id := range input.EdgeIDs {
		if seenEdge[id] {
			continue
		}
		seenEdge[id] = true
		if !edgesByID[id] {
			addErr(fmt.Sprintf("edge_ids[%d]", i), "edge_not_found", fmt.Sprintf("画布中不存在连线 %s。", id))
			continue
		}
		ops = append(ops, canvasdomain.Operation{Type: "disconnect", NodeID: id})
	}
	seenNode := make(map[uuid.UUID]bool)
	for i, id := range input.NodeIDs {
		if seenNode[id] {
			continue
		}
		seenNode[id] = true
		if !nodesByID[id] {
			addErr(fmt.Sprintf("node_ids[%d]", i), "node_not_found", fmt.Sprintf("画布中不存在节点 %s。", id))
			continue
		}
		ops = append(ops, canvasdomain.Operation{Type: "delete_node", NodeID: id})
	}
	if len(errorsList) > 0 {
		return nil, &canvasValidationReport{OK: false, Code: "delete_validation_failed", Errors: errorsList}
	}
	if _, err := canvasdomain.ApplyOperations(doc, ops); err != nil {
		return nil, &canvasValidationReport{
			OK:   false,
			Code: "domain_validation_failed",
			Errors: []canvasValidationIssue{{
				Path:    "delete",
				Code:    "domain_invariant_rejected",
				Message: fmt.Sprintf("删除校验未通过：%v", err),
			}},
		}
	}
	return ops, nil
}
