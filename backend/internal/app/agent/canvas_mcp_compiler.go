package agent

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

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
	if len(doc.Nodes)+len(input.Nodes) > canvasdomain.MaxNodes {
		addErr("nodes", "canvas_node_limit", fmt.Sprintf("超出画布总节点上限（%d）。", canvasdomain.MaxNodes))
	}
	if len(doc.Edges)+len(input.Edges) > canvasdomain.MaxEdges {
		addErr("edges", "canvas_edge_limit", fmt.Sprintf("超出画布总连线上限（%d）。", canvasdomain.MaxEdges))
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
		columns = canvasGridColumns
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

		if spec.PromptRef != "" {
			if spec.Kind != canvasdomain.NodeTypeImage || spec.MediaAssetID != "" || spec.Text != "" {
				addErr(path+".prompt_ref", "invalid_image_draft", "仅图片草稿可使用 prompt_ref，不能同时设置素材或另一份正文。")
			}
			continue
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

	parentOf, parentRefIdx := resolveSceneParents(input.Nodes, refToIndex, refToID, existingByID, addErr)
	resolvedEdges := resolveSceneEdges(doc.Edges, input.Edges, refToIndex, refToID, refToKind, existingByID, addErr)
	drafts := resolveImageDrafts(input.Nodes, resolvedEdges, existingByID, addErr)

	if len(errorsList) > 0 {
		return compiledCanvasScene{}, &canvasValidationReport{
			OK:       false,
			Code:     "scene_validation_failed",
			Errors:   errorsList,
			Warnings: warningsList,
		}
	}

	boxes, layoutErr := layoutCanvasSceneBoxes(doc.Nodes, input, placement, layout, columns, parentOf, parentRefIdx, existingByID, resolvedEdges, addErr, addWarn)
	if layoutErr {
		return compiledCanvasScene{}, &canvasValidationReport{
			OK:       false,
			Code:     "scene_validation_failed",
			Errors:   errorsList,
			Warnings: warningsList,
		}
	}

	// When an author reuses a text card, keep alternate drafts in one
	// column beside it. Never rearrange older cards or override manual layout.
	if len(boxes) == 1 && placement == "auto_right" && layout != "manual" && input.Nodes[0].ParentRef == "" {
		if source, ok := existingByID[drafts[0].id]; ok {
			base := nodeBox(source)
			boxes[0].x = base.x + base.w + canvasMCPFlowLayerGap
			boxes[0].y = base.y + max(0, (base.h-boxes[0].h)/2)
			boxes[0].y = firstFreeRow(doc.Nodes, boxes[0])
		}
	}

	ops, receipts, edgeReceipts, sceneBounds := emitCanvasSceneOperations(
		input.Nodes,
		boxes,
		maxZ,
		commandID,
		refToID,
		parentOf,
		parentRefIdx,
		mediaIDs,
		drafts,
		resolvedEdges,
	)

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

func resolveSceneParents(
	nodes []canvasSceneNodeSpec,
	refToIndex map[string]int,
	refToID map[string]uuid.UUID,
	existingByID map[uuid.UUID]canvasdomain.Node,
	addErr func(path, code, msg string),
) (map[int]*uuid.UUID, map[int]int) {
	parentOf := make(map[int]*uuid.UUID, len(nodes))
	parentRefIdx := make(map[int]int, len(nodes))
	for i, spec := range nodes {
		parentRefIdx[i] = -1
		if strings.TrimSpace(spec.ParentRef) == "" {
			continue
		}
		path := fmt.Sprintf("nodes[%d].parent_ref", i)
		if pIdx, ok := refToIndex[spec.ParentRef]; ok {
			if nodes[pIdx].Kind != canvasdomain.NodeTypeGroup {
				addErr(path, "parent_not_group", fmt.Sprintf("parent_ref %q 指向的节点类型为 %s，必须指向 group 分组容器。", spec.ParentRef, nodes[pIdx].Kind))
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

	visitState := make([]uint8, len(nodes))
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
	for i := range nodes {
		if checkCycle(i) {
			addErr(fmt.Sprintf("nodes[%d].parent_ref", i), "parent_cycle", "检测到分组嵌套循环，请修正 parent_ref。")
		}
	}
	return parentOf, parentRefIdx
}

func resolveSceneEdges(
	existingEdges []canvasdomain.Edge,
	edges []canvasSceneEdgeSpec,
	refToIndex map[string]int,
	refToID map[string]uuid.UUID,
	refToKind map[string]string,
	existingByID map[uuid.UUID]canvasdomain.Node,
	addErr func(path, code, msg string),
) []resolvedCanvasEdge {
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

	existingEdgePairs := make(map[string]bool, len(existingEdges))
	for _, e := range existingEdges {
		if len(e.Binding) == 0 {
			existingEdgePairs[e.SourceNodeID.String()+"->"+e.TargetNodeID.String()] = true
		}
	}
	seenEdgePairs := make(map[string]bool, len(edges))
	resolvedEdges := make([]resolvedCanvasEdge, 0, len(edges))
	for i, edge := range edges {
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
		resolvedEdges = append(resolvedEdges, resolvedCanvasEdge{fromID: fromID, toID: toID, fromIx: fromIx, toIx: toIx})
	}
	return resolvedEdges
}

func layoutCanvasSceneBoxes(
	existingNodes []canvasdomain.Node,
	input canvasCreateSceneInput,
	placement, layout string,
	columns int,
	parentOf map[int]*uuid.UUID,
	parentRefIdx map[int]int,
	existingByID map[uuid.UUID]canvasdomain.Node,
	resolvedEdges []resolvedCanvasEdge,
	addErr func(path, code, msg string),
	addWarn func(path, code, msg string),
) ([]canvasBox, bool) {
	boxes := make([]canvasBox, len(input.Nodes))
	for i, spec := range input.Nodes {
		w, h := newCardSize(spec.Kind, spec.Text)
		if spec.Width != nil {
			w = *spec.Width
		}
		if spec.Height != nil {
			h = *spec.Height
		}
		boxes[i] = canvasBox{w: w, h: h}
	}

	if layout == "manual" {
		for i, spec := range input.Nodes {
			boxes[i].x = *spec.X
			boxes[i].y = *spec.Y
		}
		// Explicit coordinates are authoritative. Report overlaps without moving any card.
		for i := 0; i < len(boxes); i++ {
			if input.Nodes[i].Kind == canvasdomain.NodeTypeGroup {
				continue
			}
			for _, old := range existingNodes {
				if old.NodeType != canvasdomain.NodeTypeGroup && boxes[i].overlaps(nodeBox(old)) {
					addWarn(fmt.Sprintf("nodes[%d]", i), "manual_overlap_detected", fmt.Sprintf("手动放置的 %q 与已有节点重叠。", input.Nodes[i].Ref))
					break
				}
			}
			for j := i + 1; j < len(boxes); j++ {
				if input.Nodes[j].Kind == canvasdomain.NodeTypeGroup {
					continue
				}
				if boxes[i].overlaps(boxes[j]) {
					addWarn(fmt.Sprintf("nodes[%d]", j), "manual_overlap_detected", fmt.Sprintf("手动坐标导致 %q 与 %q 存在重叠，建议改用自动布局或拉开间距。", input.Nodes[i].Ref, input.Nodes[j].Ref))
				}
			}
		}
		return boxes, false
	}

	// Plan each existing parent independently. Its children must neither
	// displace top-level nodes nor inherit positions from unrelated groups.
	childrenOf := make(map[int][]int)
	roots := make(map[uuid.UUID][]int)
	var parents []uuid.UUID
	for i := range input.Nodes {
		if p := parentRefIdx[i]; p >= 0 {
			childrenOf[p] = append(childrenOf[p], i)
		} else {
			var parent uuid.UUID
			if parentOf[i] != nil {
				parent = *parentOf[i]
			}
			if len(roots[parent]) == 0 {
				parents = append(parents, parent)
			}
			roots[parent] = append(roots[parent], i)
		}
	}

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

	arrangeSiblings := func(members []int, cols int) (float64, float64) {
		cards := make([]canvasBox, len(members))
		for i, idx := range members {
			cards[i] = boxes[idx]
		}
		var width, height float64
		if layout == "grid" {
			width, height = arrangeGrid(cards, cols)
		} else {
			layers := flowLayers(members, parentRefIdx, resolvedEdges)
			width, height = arrangeFlow(cards, layers, layout == "flow_horizontal")
		}
		for i, idx := range members {
			shiftSubtree(idx, cards[i].x-boxes[idx].x, cards[i].y-boxes[idx].y)
		}
		return width, height
	}

	var layoutSet func(members []int) (float64, float64)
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
		return arrangeSiblings(members, columns)
	}

	for _, parent := range parents {
		members := roots[parent]
		width, height := layoutSet(members)
		var x, y float64
		if parent == uuid.Nil {
			x, y = canvasAnchor(existingNodes, placement, width, height)
		} else {
			var fits bool
			x, y, fits = groupSlot(existingByID[parent], existingByID, width, height)
			if !fits && layout == "grid" && input.Columns == 0 {
				for cols := min(columns, len(members)) - 1; cols > 0 && !fits; cols-- {
					width, height = arrangeSiblings(members, cols)
					x, y, fits = groupSlot(existingByID[parent], existingByID, width, height)
				}
			}
			if !fits {
				addErr(fmt.Sprintf("nodes[%d].parent_ref", members[0]), "group_space_exhausted", "已有分组没有足够空位。请减少列数、缩小本批节点，或改用新分组。")
				return nil, true
			}
		}
		for _, idx := range members {
			shiftSubtree(idx, x, y)
		}
	}
	return boxes, false
}

type imageDraftSource struct {
	id   uuid.UUID
	text string
}

// Only an unambiguous, visible text → image connection can supply a draft.
// The prompt comes from the same snapshot as the scene, never from a second input.
func resolveImageDrafts(nodes []canvasSceneNodeSpec, edges []resolvedCanvasEdge, existing map[uuid.UUID]canvasdomain.Node, addErr func(string, string, string)) map[int]imageDraftSource {
	drafts := make(map[int]imageDraftSource)
	for i, n := range nodes {
		if n.PromptRef == "" {
			continue
		}
		var source imageDraftSource
		incoming := 0
		for _, edge := range edges {
			if edge.toIx != i {
				continue
			}
			incoming++
			source.id = edge.fromID
			if edge.fromIx >= 0 {
				from := nodes[edge.fromIx]
				if from.Kind == canvasdomain.NodeTypeText && n.PromptRef == from.Ref {
					source.text = strings.TrimSpace(from.Text)
				}
			} else if from := existing[edge.fromID]; from.NodeType == canvasdomain.NodeTypeText && n.PromptRef == edge.fromID.String() {
				source.text = extractNodeTextPreview(from, 0)
			}
		}
		if incoming != 1 || source.text == "" || utf8.RuneCountInString(source.text) > 10000 {
			addErr(fmt.Sprintf("nodes[%d].prompt_ref", i), "invalid_prompt_edge", "图片草稿须且仅须连接 prompt_ref 指定的非空文本节点。")
			continue
		}
		drafts[i] = source
	}
	return drafts
}

func emitCanvasSceneOperations(
	nodes []canvasSceneNodeSpec,
	boxes []canvasBox,
	maxZ int32,
	commandID uuid.UUID,
	refToID map[string]uuid.UUID,
	parentOf map[int]*uuid.UUID,
	parentRefIdx map[int]int,
	mediaIDs map[int]uuid.UUID,
	drafts map[int]imageDraftSource,
	resolvedEdges []resolvedCanvasEdge,
) ([]canvasdomain.Operation, []canvasCreatedNodeReceipt, []canvasCreatedEdgeReceipt, canvasBounds) {
	// Ensure groups are emitted before their children so validParents holds incrementally and z_index orders cleanly
	orderedIndices := make([]int, 0, len(nodes))
	emitted := make([]bool, len(nodes))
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
	for i := range nodes {
		emitOrder(i)
	}

	ops := make([]canvasdomain.Operation, 0, len(nodes)+len(resolvedEdges))
	receipts := make([]canvasCreatedNodeReceipt, 0, len(nodes))
	sceneBounds := canvasBounds{MinX: math.Inf(1), MinY: math.Inf(1), MaxX: math.Inf(-1), MaxY: math.Inf(-1)}

	for orderPos, idx := range orderedIndices {
		spec := nodes[idx]
		b := boxes[idx]
		w, h := b.w, b.h
		x, y := b.x, b.y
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

		var promptNodeID *uuid.UUID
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
			if source, ok := drafts[idx]; ok {
				composer := prompt.NewTextDraft(source.text)
				node.Config.Draft = &canvasdomain.Draft{Composer: &composer}
				node.Config.Editor = &canvasdomain.EditorConfig{SchemaVersion: 1, Parameters: &canvasdomain.EditorParameters{Mode: "GENERATE"}}
				promptNodeID = &source.id
				break
			}
			assetID := mediaIDs[idx]
			node.RefType = canvasdomain.RefTypeMediaAsset
			node.RefID = &assetID
		}

		ops = append(ops, canvasdomain.Operation{
			Type: canvasdomain.OperationCreateNode,
			Node: &node,
		})
		receipts = append(receipts, canvasCreatedNodeReceipt{
			PromptNodeID: promptNodeID,
			Ref:          spec.Ref,
			NodeID:       nodeID,
			Kind:         spec.Kind,
			Title:        node.Title,
			ParentID:     node.ParentID,
			X:            x,
			Y:            y,
			Width:        w,
			Height:       h,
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

	return ops, receipts, edgeReceipts, sceneBounds
}
