package agent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

const (
	canvasMCPReadGuideTool      = "read_guide"
	canvasMCPInspectTool        = "inspect"
	canvasMCPCreateSceneTool    = "create_scene"
	canvasMCPPatchNodesTool     = "patch_nodes"
	canvasMCPDeleteElementsTool = "delete_elements"
)

var (
	canvasMCPAllRoles   = []string{"producer", "scriptwriter", "script", "asset_director", "art", "production", "storyboard", "shot", "voice", "edit", "continuity_reviewer", "qa"}
	canvasMCPWriteRoles = []string{"producer", "scriptwriter", "script", "asset_director", "art", "production", "shot", "voice", "edit"}
	canvasMCPDeleteRole = []string{"producer", "production", "edit"}
)

type canvasToolStore interface {
	ReadCall(context.Context, uuid.UUID, uuid.UUID, domain.CallIdentity) (domain.CallReceipt, error)
	ValidateGrant(context.Context, domain.Grant) (domain.Grant, error)
	ExecuteAtomicTool(context.Context, string, domain.CallInput, func(*gorm.DB, domain.Scope, uuid.UUID) (domain.CallResult, error)) (domain.CallReceipt, error)
}

type canvasToolRunner struct {
	store       canvasToolStore
	db          *gorm.DB
	graph       func(*gorm.DB) *pgcanvas.Store
	target      func(context.Context, *gorm.DB, domain.Scope) (domain.Scope, error)
	mainCanvas  func(context.Context, domain.Scope) (uuid.UUID, error)
	verifyMedia func(context.Context, domain.Scope) mediaAssetVerifier
	runtime     canvas.YjsCommandRuntime
	notify      func(uuid.UUID)
}

// CanvasMCPTools constructs the high-level declarative MCP tool catalog mounted at /internal/canvas-mcp.
func (b *Boundary) CanvasMCPTools() []app.Tool {
	if b == nil || b.canvasRuntime == nil || b.canvasBindings != nil {
		return nil
	}
	return canvasMCPToolCatalog()
}

func canvasMCPToolCatalog() []app.Tool {
	return []app.Tool{
		{
			Descriptor: app.ToolDescriptor{
				Name:            canvasMCPReadGuideTool,
				Roles:           canvasMCPAllRoles,
				Description:     "按需读取画布声明式场景指南与范例（topics 可选 quickstart/nodes/layout/grouping/edges/media），默认返回快速上手。",
				Parameters:      json.RawMessage(`{"type":"object","properties":{"topics":{"type":"array","items":{"type":"string","enum":["quickstart","nodes","layout","grouping","edges","media"]},"maxItems":6}},"additionalProperties":false}`),
				Effect:          "read",
				ContractVersion: "v1",
				Replay:          "idempotent",
			},
		},
		{
			Descriptor: app.ToolDescriptor{
				Name:            canvasMCPInspectTool,
				Roles:           canvasMCPAllRoles,
				Description:     "读取当前画布修订基线、整体内容外接框 bounds、节点索引与连线摘要，支持按 node_ids 下钻查看完整内容；省略 canvas_id 时自动定位当前会话或项目主画布。",
				Parameters:      json.RawMessage(`{"type":"object","properties":{"canvas_id":{"type":"string","format":"uuid"},"node_ids":{"type":"array","items":{"type":"string","format":"uuid"},"maxItems":32},"include_edges":{"type":"boolean"}},"additionalProperties":false}`),
				Effect:          "read",
				ContractVersion: "v1",
				Replay:          "idempotent",
			},
		},
		{
			Descriptor: app.ToolDescriptor{
				Name:            canvasMCPCreateSceneTool,
				Roles:           canvasMCPWriteRoles,
				Description:     "以声明式 JSON 在画布上批量创建分组(group)、卡片(text)、彩色便签(sticky_note)、图片草稿(image + prompt_ref)、项目媒体(image/video/audio)与连线(edges)，自动防重叠布局并立即实时同步到前端画布（无需手动确认）。校验失败时返回结构化 errors 供修正重试。",
				Parameters:      json.RawMessage(`{"type":"object","required":["nodes"],"properties":{"canvas_id":{"type":"string","format":"uuid"},"operation_id":{"type":"string"},"expected_revision":{"type":"integer","minimum":1},"placement":{"type":"string","enum":["auto_right","auto_below","origin"]},"layout":{"type":"string","enum":["grid","flow_horizontal","flow_vertical","manual"]},"columns":{"type":"integer","minimum":1,"maximum":6},"nodes":{"type":"array","minItems":1,"maxItems":60,"items":{"type":"object","required":["ref","kind","title"],"properties":{"ref":{"type":"string","pattern":"^[a-zA-Z0-9_-]{1,48}$"},"kind":{"type":"string","enum":["text","sticky_note","group","image","video","audio"]},"title":{"type":"string","minLength":1,"maxLength":128},"text":{"type":"string","maxLength":10000},"format":{"type":"string","enum":["markdown","plain"]},"color":{"type":"string","enum":["neutral","cyan","indigo","purple","orange","yellow"]},"font_size":{"type":"string","enum":["auto","small","body","title","large"]},"media_asset_id":{"type":"string","format":"uuid"},"prompt_ref":{"type":"string","minLength":1,"maxLength":48,"description":"仅 image 草稿。关联唯一的文本上游 ref 或 UUID，须同时声明对应连线，不能填写 media_asset_id。不执行生成。"},"parent_ref":{"type":"string"},"x":{"type":"number"},"y":{"type":"number"},"width":{"type":"number","minimum":120,"maximum":2000},"height":{"type":"number","minimum":80,"maximum":2000}},"additionalProperties":false}},"edges":{"type":"array","maxItems":99,"items":{"type":"object","required":["from","to"],"properties":{"from":{"type":"string"},"to":{"type":"string"}},"additionalProperties":false}}},"additionalProperties":false}`),
				Effect:          "write",
				ContractVersion: "v1",
				Replay:          "idempotent",
			},
		},
		{
			Descriptor: app.ToolDescriptor{
				Name:            canvasMCPPatchNodesTool,
				Roles:           canvasMCPWriteRoles,
				Description:     "按 expected_revision 增量修改画布已有节点（标题、正文、便签颜色/字号、位置/尺寸、所属分组）或增删连线，落库后自动实时同步前端画布。",
				Parameters:      json.RawMessage(`{"type":"object","required":["expected_revision"],"properties":{"canvas_id":{"type":"string","format":"uuid"},"operation_id":{"type":"string"},"expected_revision":{"type":"integer","minimum":1},"updates":{"type":"array","maxItems":60,"items":{"type":"object","required":["node_id"],"properties":{"node_id":{"type":"string","format":"uuid"},"title":{"type":"string","minLength":1,"maxLength":128},"text":{"type":"string","maxLength":10000},"format":{"type":"string","enum":["markdown","plain"]},"color":{"type":"string","enum":["neutral","cyan","indigo","purple","orange","yellow"]},"font_size":{"type":"string","enum":["auto","small","body","title","large"]},"x":{"type":"number"},"y":{"type":"number"},"width":{"type":"number","minimum":120,"maximum":2000},"height":{"type":"number","minimum":80,"maximum":2000},"parent_id":{"type":"string","format":"uuid"},"clear_parent_id":{"type":"boolean"}},"additionalProperties":false}},"add_edges":{"type":"array","maxItems":60,"items":{"type":"object","required":["from","to"],"properties":{"from":{"type":"string","format":"uuid"},"to":{"type":"string","format":"uuid"}},"additionalProperties":false}},"remove_edge_ids":{"type":"array","maxItems":60,"items":{"type":"string","format":"uuid"}}},"additionalProperties":false}`),
				Effect:          "write",
				ContractVersion: "v1",
				Replay:          "idempotent",
			},
		},
		{
			Descriptor: app.ToolDescriptor{
				Name:            canvasMCPDeleteElementsTool,
				Roles:           canvasMCPDeleteRole,
				Description:     "按 expected_revision 删除指定 node_ids 或 edge_ids，落库后自动实时同步前端画布。",
				Parameters:      json.RawMessage(`{"type":"object","required":["expected_revision"],"properties":{"canvas_id":{"type":"string","format":"uuid"},"operation_id":{"type":"string"},"expected_revision":{"type":"integer","minimum":1},"node_ids":{"type":"array","maxItems":60,"items":{"type":"string","format":"uuid"}},"edge_ids":{"type":"array","maxItems":60,"items":{"type":"string","format":"uuid"}}},"additionalProperties":false}`),
				Effect:          "write",
				ContractVersion: "v1",
				Replay:          "idempotent",
			},
		},
	}
}

func (b *canvasToolRunner) resolveCanvasTargetID(ctx context.Context, scope domain.Scope, requested *uuid.UUID) (uuid.UUID, error) {
	if requested != nil && *requested != uuid.Nil {
		if scope.CanvasID != nil && *scope.CanvasID != *requested {
			return uuid.Nil, domain.ErrNotFound
		}
		return *requested, nil
	}
	if scope.CanvasID != nil && *scope.CanvasID != uuid.Nil {
		return *scope.CanvasID, nil
	}
	if b.mainCanvas == nil {
		return uuid.Nil, domain.ErrNotFound
	}
	return b.mainCanvas(ctx, scope)
}

func (b *Boundary) mainCanvasTarget(ctx context.Context, scope domain.Scope) (uuid.UUID, error) {
	db := b.db.WithContext(ctx)
	binding := pgworkspace.MainCanvasProjection(db, scope.OrgID, scope.ProjectID, false)
	var id uuid.UUID
	err := db.Table("(?) AS main_canvas", pgcanvas.LiveMainCanvasProjection(db, binding, false)).
		Select("canvas_id").Row().Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return uuid.Nil, domain.ErrNotFound
	}
	return id, err
}

func (b *Boundary) verifyProjectMediaAsset(ctx context.Context, scope domain.Scope) mediaAssetVerifier {
	return func(assetID uuid.UUID, expectedKind string) error {
		asset, err := media.NewAssetQuery(pgmedia.NewScopedStore(b.db.WithContext(ctx), mediawire.NewMediaWorkerScopeAccess)).
			Reference(ctx, mediawire.Actor(app.Principal(scope)), scope.ProjectID, assetID)
		if err != nil {
			return errors.New("资产不存在或无访问权限")
		}
		if !strings.EqualFold(asset.Kind, expectedKind) {
			return fmt.Errorf("资产类型为 %s，与节点类型 %s 不匹配", asset.Kind, expectedKind)
		}
		return nil
	}
}

func validationFailureReceipt(name string, in domain.CallInput, report *canvasValidationReport) domain.CallReceipt {
	raw, _ := json.Marshal(report)
	return domain.CallReceipt{
		Kind: "tool",
		Name: name,
		Call: in.Call,
		CallResult: domain.CallResult{
			Status: domain.CallStatusFailed,
			Result: raw,
		},
	}
}

// AtomicCanvasTool executes one high-level Canvas MCP tool under Go's authority and Yjs commit lock.
func (b *Boundary) AtomicCanvasTool(ctx context.Context, name string, in domain.CallInput) (domain.CallReceipt, error) {
	if b == nil || b.canvasRuntime == nil || b.canvasBindings != nil {
		return domain.CallReceipt{}, domain.ErrUnavailable
	}
	runner := canvasToolRunner{
		store: b.Store, db: b.db, graph: canvasStore, target: b.canvasTargetScope, mainCanvas: b.mainCanvasTarget,
		verifyMedia: b.verifyProjectMediaAsset, runtime: b.canvasRuntime, notify: b.canvasNotify,
	}
	return runner.execute(ctx, name, in)
}

func (b *canvasToolRunner) execute(ctx context.Context, name string, in domain.CallInput) (domain.CallReceipt, error) {
	if in.MaxMicros < 0 || in.Call.InputHash != domain.Hash(in.Input) {
		return domain.CallReceipt{}, domain.ErrInvalid
	}
	switch name {
	case canvasMCPReadGuideTool:
		return b.executeCanvasReadGuide(in)
	case canvasMCPInspectTool:
		return b.executeCanvasInspect(ctx, in)
	case canvasMCPCreateSceneTool:
		return b.executeCanvasCreateScene(ctx, in)
	case canvasMCPPatchNodesTool:
		return b.executeCanvasPatchNodes(ctx, in)
	case canvasMCPDeleteElementsTool:
		return b.executeCanvasDeleteElements(ctx, in)
	default:
		return domain.CallReceipt{}, domain.ErrNotFound
	}
}

func (b *canvasToolRunner) executeCanvasReadGuide(in domain.CallInput) (domain.CallReceipt, error) {
	var input struct {
		Topics []string `json:"topics,omitempty"`
	}
	if len(in.Input) > 0 {
		if err := decode(in.Input, &input); err != nil {
			return domain.CallReceipt{}, err
		}
	}
	raw, err := json.Marshal(renderCanvasMCPGuide(input.Topics))
	if err != nil {
		return domain.CallReceipt{}, err
	}
	return domain.CallReceipt{
		Kind: "tool",
		Name: canvasMCPReadGuideTool,
		Call: in.Call,
		CallResult: domain.CallResult{
			Status: domain.CallStatusCompleted,
			Result: raw,
		},
	}, nil
}

func (b *canvasToolRunner) executeCanvasInspect(ctx context.Context, in domain.CallInput) (domain.CallReceipt, error) {
	var input struct {
		CanvasID     *uuid.UUID  `json:"canvas_id,omitempty"`
		NodeIDs      []uuid.UUID `json:"node_ids,omitempty"`
		IncludeEdges *bool       `json:"include_edges,omitempty"`
	}
	if len(in.Input) > 0 {
		if err := decode(in.Input, &input); err != nil {
			return domain.CallReceipt{}, err
		}
	}
	grant, err := b.store.ValidateGrant(ctx, in.Grant)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	canvasID, err := b.resolveCanvasTargetID(ctx, grant.Scope, input.CanvasID)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	scopeWithCanvas := grant.Scope
	scopeWithCanvas.CanvasID = &canvasID
	target, err := b.target(ctx, b.db, scopeWithCanvas)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	state, err := b.graph(b.db).LoadYjs(ctx, app.Principal(target), canvasID)
	if err != nil {
		return domain.CallReceipt{}, businessError(err)
	}
	if state.Document.ProjectID != target.ProjectID {
		return domain.CallReceipt{}, domain.ErrNotFound
	}

	doc := state.CommandDocument
	includeEdges := input.IncludeEdges == nil || *input.IncludeEdges

	summaries := make([]map[string]any, 0, min(len(doc.Nodes), canvasMCPMaxInspectList))
	byID := make(map[uuid.UUID]canvasdomain.Node, len(doc.Nodes))
	for i, n := range doc.Nodes {
		byID[n.ID] = n
		if i >= canvasMCPMaxInspectList {
			continue
		}
		w, h := n.Footprint()
		entry := map[string]any{
			"id":        n.ID,
			"node_type": n.NodeType,
			"title":     n.Title,
			"x":         n.X,
			"y":         n.Y,
			"width":     w,
			"height":    h,
		}
		if n.ParentID != nil {
			entry["parent_id"] = n.ParentID
		}
		if preview := extractNodeTextPreview(n, 160); preview != "" {
			entry["text_preview"] = preview
		}
		if n.RefID != nil {
			entry["ref_id"] = n.RefID
		}
		summaries = append(summaries, entry)
	}

	edgesOut := make([]map[string]any, 0)
	if includeEdges {
		for i, e := range doc.Edges {
			if i >= canvasMCPMaxInspectList {
				break
			}
			edgesOut = append(edgesOut, map[string]any{
				"id":             e.ID,
				"edge_type":      e.EdgeType,
				"source_node_id": e.SourceNodeID,
				"target_node_id": e.TargetNodeID,
			})
		}
	}

	details := make([]map[string]any, 0, len(input.NodeIDs))
	for _, nid := range input.NodeIDs {
		n, ok := byID[nid]
		if !ok {
			continue
		}
		w, h := n.Footprint()
		item := map[string]any{
			"id":        n.ID,
			"node_type": n.NodeType,
			"title":     n.Title,
			"x":         n.X,
			"y":         n.Y,
			"width":     w,
			"height":    h,
			"text":      extractNodeTextPreview(n, 0),
		}
		if n.ParentID != nil {
			item["parent_id"] = n.ParentID
		}
		if n.RefID != nil {
			item["ref_type"] = n.RefType
			item["ref_id"] = n.RefID
		}
		details = append(details, item)
	}

	payload, err := json.Marshal(map[string]any{
		"canvas_id":      canvasID,
		"name":           state.Document.Name,
		"revision":       state.Document.Revision,
		"commit_seq":     state.CommitSeq,
		"writable":       state.Document.Permissions.Write,
		"bounds":         computeDocumentBounds(doc.Nodes),
		"total_nodes":    len(doc.Nodes),
		"total_edges":    len(doc.Edges),
		"nodes":          summaries,
		"edges":          edgesOut,
		"details":        details,
		"truncated_list": len(doc.Nodes) > canvasMCPMaxInspectList,
	})
	if err != nil {
		return domain.CallReceipt{}, err
	}
	return domain.CallReceipt{
		Kind: "tool",
		Name: canvasMCPInspectTool,
		Call: in.Call,
		CallResult: domain.CallResult{
			Status: domain.CallStatusCompleted,
			Result: payload,
		},
	}, nil
}

func (b *canvasToolRunner) executeCanvasCreateScene(ctx context.Context, in domain.CallInput) (domain.CallReceipt, error) {
	// Return prior committed receipt immediately on idempotent replay.
	if old, err := b.store.ReadCall(ctx, in.Grant.RootRunID, in.Grant.SubmissionID, in.Call); err == nil {
		if old.Kind != "tool" || old.Name != canvasMCPCreateSceneTool || old.Call.InputHash != in.Call.InputHash || old.MaxMicros != in.MaxMicros {
			return domain.CallReceipt{}, domain.ErrConflict
		}
		return old, nil
	} else if !errors.Is(err, domain.ErrNotFound) {
		return domain.CallReceipt{}, err
	}

	grant, err := b.store.ValidateGrant(ctx, in.Grant)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	var input canvasCreateSceneInput
	if err := decode(in.Input, &input); err != nil {
		return domain.CallReceipt{}, err
	}
	canvasID, err := b.resolveCanvasTargetID(ctx, grant.Scope, input.CanvasID)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	scopeWithCanvas := grant.Scope
	scopeWithCanvas.CanvasID = &canvasID
	target, err := b.target(ctx, b.db, scopeWithCanvas)
	if err != nil {
		return domain.CallReceipt{}, err
	}

	opKey := strings.TrimSpace(input.OperationID)
	if opKey == "" {
		opKey = in.Call.CallID
	}
	commandID := uuid.NewSHA1(grant.RootRunID, []byte("canvas-mcp:scene:"+grant.SubmissionID.String()+":"+opKey))
	actor := app.Principal(target)
	verifyMedia := b.verifyMedia(ctx, grant.Scope)

	maxAttempts := 1
	if input.ExpectedRevision == nil {
		maxAttempts = 3
	}

	for attempt := 0; attempt < maxAttempts; attempt++ {
		store := b.graph(b.db)
		state, err := store.LoadYjs(ctx, actor, canvasID)
		if err != nil {
			return domain.CallReceipt{}, businessError(err)
		}
		if state.Document.ProjectID != target.ProjectID || !state.Document.Permissions.Write {
			return domain.CallReceipt{}, domain.ErrNotFound
		}

		expectedRev := int64(state.Document.Revision)
		if input.ExpectedRevision != nil {
			expectedRev = *input.ExpectedRevision
		}
		compiled, report := compileCanvasCreateScene(state.CommandDocument, input, commandID, verifyMedia)
		if report != nil {
			return validationFailureReceipt(canvasMCPCreateSceneTool, in, report), nil
		}

		prepared, err := canvas.NewYjsService(store, b.runtime).PrepareCommands(ctx, actor, canvasID, canvas.YjsCommandInput{
			CommandID:         commandID,
			SessionID:         grant.SubmissionID,
			ExpectedRevision:  expectedRev,
			ExpectedCommitSeq: &state.CommitSeq,
			Operations:        compiled.Operations,
		})
		if err != nil {
			if input.ExpectedRevision == nil && errors.Is(err, canvas.ErrYjsContention) && attempt+1 < maxAttempts {
				continue
			}
			return domain.CallReceipt{}, businessError(err)
		}

		receipt, err := b.store.ExecuteAtomicTool(ctx, canvasMCPCreateSceneTool, in, func(tx *gorm.DB, s domain.Scope, _ uuid.UUID) (domain.CallResult, error) {
			s.CanvasID = &canvasID
			txTarget, err := b.target(tx.Statement.Context, tx, s)
			if err != nil {
				return domain.CallResult{}, err
			}
			commitReceipt, err := canvas.NewYjsService(b.graph(tx), b.runtime).CommitCommands(tx.Statement.Context, app.Principal(txTarget), prepared)
			if err != nil {
				return domain.CallResult{}, businessError(err)
			}
			if commitReceipt.Status != canvas.YjsReceiptStatusAccepted {
				return domain.CallResult{}, errors.Join(domain.ErrConflict, canvas.ErrYjsContention)
			}
			focusNodeID := uuid.Nil
			if len(compiled.CreatedNodes) > 0 {
				focusNodeID = compiled.CreatedNodes[0].NodeID
				for _, node := range compiled.CreatedNodes {
					if node.PromptNodeID != nil {
						focusNodeID = node.NodeID
						break
					}
				}
			}
			out := map[string]any{
				"status":        "written",
				"canvas_id":     canvasID,
				"revision":      commitReceipt.ContentRevision,
				"commit_seq":    commitReceipt.CommitSeq,
				"focus_node_id": focusNodeID,
				"created_count": len(compiled.CreatedNodes),
				"created_nodes": compiled.CreatedNodes,
				"created_edges": compiled.CreatedEdges,
				"bounds":        compiled.Bounds,
			}
			if len(compiled.Warnings) > 0 {
				out["warnings"] = compiled.Warnings
			}
			body, err := json.Marshal(out)
			return domain.CallResult{Status: domain.CallStatusCompleted, Result: body}, err
		})
		if err != nil {
			if input.ExpectedRevision == nil && errors.Is(err, canvas.ErrYjsContention) && attempt+1 < maxAttempts {
				continue
			}
			return domain.CallReceipt{}, err
		}
		if receipt.Status == domain.CallStatusCompleted && b.notify != nil {
			b.notify(canvasID)
		}
		return receipt, nil
	}
	return domain.CallReceipt{}, domain.ErrConflict
}

func (b *canvasToolRunner) executeCanvasPatchNodes(ctx context.Context, in domain.CallInput) (domain.CallReceipt, error) {
	if old, err := b.store.ReadCall(ctx, in.Grant.RootRunID, in.Grant.SubmissionID, in.Call); err == nil {
		if old.Kind != "tool" || old.Name != canvasMCPPatchNodesTool || old.Call.InputHash != in.Call.InputHash || old.MaxMicros != in.MaxMicros {
			return domain.CallReceipt{}, domain.ErrConflict
		}
		return old, nil
	} else if !errors.Is(err, domain.ErrNotFound) {
		return domain.CallReceipt{}, err
	}

	grant, err := b.store.ValidateGrant(ctx, in.Grant)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	var input canvasPatchNodesInput
	if err := decode(in.Input, &input); err != nil {
		return domain.CallReceipt{}, err
	}
	if input.ExpectedRevision < 1 {
		return validationFailureReceipt(canvasMCPPatchNodesTool, in, &canvasValidationReport{
			OK:   false,
			Code: "expected_revision_required",
			Errors: []canvasValidationIssue{{
				Path:    "expected_revision",
				Code:    "expected_revision_required",
				Message: "增量修改必须传入通过 canvas_inspect 获取的 expected_revision（>= 1）。",
			}},
		}), nil
	}
	canvasID, err := b.resolveCanvasTargetID(ctx, grant.Scope, input.CanvasID)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	scopeWithCanvas := grant.Scope
	scopeWithCanvas.CanvasID = &canvasID
	target, err := b.target(ctx, b.db, scopeWithCanvas)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	actor := app.Principal(target)
	store := b.graph(b.db)
	state, err := store.LoadYjs(ctx, actor, canvasID)
	if err != nil {
		return domain.CallReceipt{}, businessError(err)
	}
	if state.Document.ProjectID != target.ProjectID || !state.Document.Permissions.Write {
		return domain.CallReceipt{}, domain.ErrNotFound
	}
	if int64(state.Document.Revision) != input.ExpectedRevision {
		return validationFailureReceipt(canvasMCPPatchNodesTool, in, &canvasValidationReport{
			OK:   false,
			Code: "canvas_context_changed",
			Errors: []canvasValidationIssue{{
				Path:    "expected_revision",
				Code:    "canvas_context_changed",
				Message: fmt.Sprintf("画布版本已更新为 %d（传入 %d），请先重新调用 canvas_inspect 再修改。", state.Document.Revision, input.ExpectedRevision),
			}},
		}), nil
	}

	opKey := strings.TrimSpace(input.OperationID)
	if opKey == "" {
		opKey = in.Call.CallID
	}
	commandID := uuid.NewSHA1(grant.RootRunID, []byte("canvas-mcp:patch:"+grant.SubmissionID.String()+":"+opKey))
	ops, report := compileCanvasPatchOperations(state.CommandDocument, input, commandID)
	if report != nil {
		return validationFailureReceipt(canvasMCPPatchNodesTool, in, report), nil
	}
	prepared, err := canvas.NewYjsService(store, b.runtime).PrepareCommands(ctx, actor, canvasID, canvas.YjsCommandInput{
		CommandID:         commandID,
		SessionID:         grant.SubmissionID,
		ExpectedRevision:  input.ExpectedRevision,
		ExpectedCommitSeq: &state.CommitSeq,
		Operations:        ops,
	})
	if err != nil {
		return domain.CallReceipt{}, businessError(err)
	}

	receipt, err := b.store.ExecuteAtomicTool(ctx, canvasMCPPatchNodesTool, in, func(tx *gorm.DB, s domain.Scope, _ uuid.UUID) (domain.CallResult, error) {
		s.CanvasID = &canvasID
		txTarget, err := b.target(tx.Statement.Context, tx, s)
		if err != nil {
			return domain.CallResult{}, err
		}
		commitReceipt, err := canvas.NewYjsService(b.graph(tx), b.runtime).CommitCommands(tx.Statement.Context, app.Principal(txTarget), prepared)
		if err != nil {
			return domain.CallResult{}, businessError(err)
		}
		if commitReceipt.Status != canvas.YjsReceiptStatusAccepted {
			return domain.CallResult{}, errors.Join(domain.ErrConflict, canvas.ErrYjsContention)
		}
		body, err := json.Marshal(map[string]any{
			"status":          "updated",
			"canvas_id":       canvasID,
			"revision":        commitReceipt.ContentRevision,
			"commit_seq":      commitReceipt.CommitSeq,
			"operation_count": len(ops),
		})
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: body}, err
	})
	if err == nil && receipt.Status == domain.CallStatusCompleted && b.notify != nil {
		b.notify(canvasID)
	}
	return receipt, err
}

func (b *canvasToolRunner) executeCanvasDeleteElements(ctx context.Context, in domain.CallInput) (domain.CallReceipt, error) {
	if old, err := b.store.ReadCall(ctx, in.Grant.RootRunID, in.Grant.SubmissionID, in.Call); err == nil {
		if old.Kind != "tool" || old.Name != canvasMCPDeleteElementsTool || old.Call.InputHash != in.Call.InputHash || old.MaxMicros != in.MaxMicros {
			return domain.CallReceipt{}, domain.ErrConflict
		}
		return old, nil
	} else if !errors.Is(err, domain.ErrNotFound) {
		return domain.CallReceipt{}, err
	}

	grant, err := b.store.ValidateGrant(ctx, in.Grant)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	var input canvasDeleteElementsInput
	if err := decode(in.Input, &input); err != nil {
		return domain.CallReceipt{}, err
	}
	if input.ExpectedRevision < 1 {
		return validationFailureReceipt(canvasMCPDeleteElementsTool, in, &canvasValidationReport{
			OK:   false,
			Code: "expected_revision_required",
			Errors: []canvasValidationIssue{{
				Path:    "expected_revision",
				Code:    "expected_revision_required",
				Message: "删除元素必须传入通过 canvas_inspect 获取的 expected_revision（>= 1）。",
			}},
		}), nil
	}
	canvasID, err := b.resolveCanvasTargetID(ctx, grant.Scope, input.CanvasID)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	scopeWithCanvas := grant.Scope
	scopeWithCanvas.CanvasID = &canvasID
	target, err := b.target(ctx, b.db, scopeWithCanvas)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	actor := app.Principal(target)
	store := b.graph(b.db)
	state, err := store.LoadYjs(ctx, actor, canvasID)
	if err != nil {
		return domain.CallReceipt{}, businessError(err)
	}
	if state.Document.ProjectID != target.ProjectID || !state.Document.Permissions.Write {
		return domain.CallReceipt{}, domain.ErrNotFound
	}
	if int64(state.Document.Revision) != input.ExpectedRevision {
		return validationFailureReceipt(canvasMCPDeleteElementsTool, in, &canvasValidationReport{
			OK:   false,
			Code: "canvas_context_changed",
			Errors: []canvasValidationIssue{{
				Path:    "expected_revision",
				Code:    "canvas_context_changed",
				Message: fmt.Sprintf("画布版本已更新为 %d（传入 %d），请先重新调用 canvas_inspect 再删除。", state.Document.Revision, input.ExpectedRevision),
			}},
		}), nil
	}

	ops, report := compileCanvasDeleteOperations(state.CommandDocument, input)
	if report != nil {
		return validationFailureReceipt(canvasMCPDeleteElementsTool, in, report), nil
	}
	opKey := strings.TrimSpace(input.OperationID)
	if opKey == "" {
		opKey = in.Call.CallID
	}
	commandID := uuid.NewSHA1(grant.RootRunID, []byte("canvas-mcp:delete:"+grant.SubmissionID.String()+":"+opKey))
	prepared, err := canvas.NewYjsService(store, b.runtime).PrepareCommands(ctx, actor, canvasID, canvas.YjsCommandInput{
		CommandID:         commandID,
		SessionID:         grant.SubmissionID,
		ExpectedRevision:  input.ExpectedRevision,
		ExpectedCommitSeq: &state.CommitSeq,
		Operations:        ops,
	})
	if err != nil {
		return domain.CallReceipt{}, businessError(err)
	}

	receipt, err := b.store.ExecuteAtomicTool(ctx, canvasMCPDeleteElementsTool, in, func(tx *gorm.DB, s domain.Scope, _ uuid.UUID) (domain.CallResult, error) {
		s.CanvasID = &canvasID
		txTarget, err := b.target(tx.Statement.Context, tx, s)
		if err != nil {
			return domain.CallResult{}, err
		}
		commitReceipt, err := canvas.NewYjsService(b.graph(tx), b.runtime).CommitCommands(tx.Statement.Context, app.Principal(txTarget), prepared)
		if err != nil {
			return domain.CallResult{}, businessError(err)
		}
		if commitReceipt.Status != canvas.YjsReceiptStatusAccepted {
			return domain.CallResult{}, errors.Join(domain.ErrConflict, canvas.ErrYjsContention)
		}
		body, err := json.Marshal(map[string]any{
			"status":        "deleted",
			"canvas_id":     canvasID,
			"revision":      commitReceipt.ContentRevision,
			"commit_seq":    commitReceipt.CommitSeq,
			"deleted_nodes": len(input.NodeIDs),
			"deleted_edges": len(input.EdgeIDs),
		})
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: body}, err
	})
	if err == nil && receipt.Status == domain.CallStatusCompleted && b.notify != nil {
		b.notify(canvasID)
	}
	return receipt, err
}
