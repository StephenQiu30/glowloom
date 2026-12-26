package agent

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/google/uuid"
	"gorm.io/gorm"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

// NewCanvasImageAgent resolves the destination of a committed MCP scene.
// The durable receipt is the only task record. No new writes, jobs or leases.
func NewCanvasImageAgent(db *gorm.DB, authority CanvasGrantProjectClient) http.Handler {
	store := independentCanvasToolStore{db: db, authority: authority}
	return agenthttp.NewCanvasImageAgent(authority.ResolveCanvasGrant, func(ctx context.Context, grant domain.Grant, call domain.CallIdentity) (domain.CanvasImageTarget, error) {
		current, err := store.admit(ctx, grant)
		if err != nil {
			return domain.CanvasImageTarget{}, mapCanvasGrantError(err)
		}
		if _, err := independentCanvasTarget(current, db, grant.Scope); err != nil {
			return domain.CanvasImageTarget{}, err
		}
		receipt, err := store.ReadCall(current, grant.RootRunID, grant.SubmissionID, call)
		if err != nil {
			return domain.CanvasImageTarget{}, err
		}
		return ResolveCanvasImageTarget(grant, call, receipt)
	})
}

// ResolveCanvasImageTarget binds a completed MCP receipt to its grant and call.
// Only one directed text → draft edge can select a quotation target.
func ResolveCanvasImageTarget(grant domain.Grant, call domain.CallIdentity, receipt domain.CallReceipt) (domain.CanvasImageTarget, error) {
	var empty domain.CanvasImageTarget
	if grant.Scope.CanvasID == nil || receipt.RootRunID != grant.RootRunID || receipt.SubmissionID != grant.SubmissionID || receipt.Call != call ||
		receipt.Kind != "tool" || receipt.Name != canvasMCPCreateSceneTool || receipt.Status != domain.CallStatusCompleted || receipt.ReceiptID == uuid.Nil || receipt.CostMicros != 0 {
		return empty, domain.ErrNotFound
	}
	var scene struct {
		Status    string                     `json:"status"`
		CanvasID  uuid.UUID                  `json:"canvas_id"`
		Revision  canvas.Revision            `json:"revision"`
		CommitSeq canvas.Revision            `json:"commit_seq"`
		Nodes     []canvasCreatedNodeReceipt `json:"created_nodes"`
		Edges     []canvasCreatedEdgeReceipt `json:"created_edges"`
	}
	if json.Unmarshal(receipt.Result, &scene) != nil || scene.Status != "written" || scene.CanvasID != *grant.Scope.CanvasID ||
		scene.Revision < 1 || scene.CommitSeq < 1 || len(scene.Edges) != 1 || len(scene.Nodes) < 1 || len(scene.Nodes) > 2 {
		return empty, domain.ErrConflict
	}
	link := scene.Edges[0]
	if link.SourceNodeID == uuid.Nil || link.TargetNodeID == uuid.Nil || link.SourceNodeID == link.TargetNodeID || link.EdgeID == uuid.Nil {
		return empty, domain.ErrConflict
	}
	var images int
	for _, node := range scene.Nodes {
		switch {
		case node.Kind == canvasdomain.NodeTypeImage && node.NodeID == link.TargetNodeID && node.PromptNodeID != nil && *node.PromptNodeID == link.SourceNodeID:
			images++
		case node.Kind == canvasdomain.NodeTypeText && node.NodeID == link.SourceNodeID:
		default:
			return empty, domain.ErrConflict
		}
	}
	if images != 1 {
		return empty, domain.ErrConflict
	}
	return domain.CanvasImageTarget{
		CanvasID: scene.CanvasID, PromptNodeID: link.SourceNodeID, NodeID: link.TargetNodeID, Revision: int64(scene.Revision),
		CommitSeq: int64(scene.CommitSeq), ReceiptID: receipt.ReceiptID,
	}, nil
}
