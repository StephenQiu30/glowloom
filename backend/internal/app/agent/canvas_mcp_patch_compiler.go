package agent

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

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
			ew, eh := node.Footprint()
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
				if upd.Text != nil && utf8.RuneCountInString(*upd.Text) > 10000 {
					addErr(path+".text", "text_too_long", "text 节点正文不能超过 10000 字符。")
					continue
				}
				if upd.Format != nil && *upd.Format != "markdown" && *upd.Format != "plain" {
					addErr(path+".format", "invalid_format", "format 仅支持 markdown 或 plain。")
					continue
				}
				expectedRaw, afterRaw := canvasTextPatchValues(node.Config, upd)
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
