package agent

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

func TestCanvasImageTaskRequiresExactCompletedScene(t *testing.T) {
	board, prompt, frame := uuid.New(), uuid.New(), uuid.New()
	grant := domain.Grant{RootRunID: uuid.New(), SubmissionID: uuid.New(), Scope: domain.Scope{CanvasID: &board}}
	call := domain.CallIdentity{TaskID: grant.RootRunID.String(), CheckpointID: grant.SubmissionID.String(), CallID: uuid.NewString(), InputHash: strings.Repeat("a", 64), Attempt: 1, ContractVersion: "v1"}
	text := canvasCreatedNodeReceipt{Kind: "text", NodeID: prompt}
	image := canvasCreatedNodeReceipt{Kind: "image", NodeID: frame, PromptNodeID: &prompt}
	edge := canvasCreatedEdgeReceipt{EdgeID: uuid.New(), SourceNodeID: prompt, TargetNodeID: frame}
	receipt := func(nodes []canvasCreatedNodeReceipt, edges []canvasCreatedEdgeReceipt) domain.CallReceipt {
		raw, err := json.Marshal(map[string]any{"status": "written", "canvas_id": board, "revision": "3", "commit_seq": "7", "created_nodes": nodes, "created_edges": edges})
		require.NoError(t, err)
		return domain.CallReceipt{ReceiptID: uuid.New(), RootRunID: grant.RootRunID, SubmissionID: grant.SubmissionID, Kind: "tool", Name: canvasMCPCreateSceneTool, Call: call, CallResult: domain.CallResult{Status: domain.CallStatusCompleted, Result: raw}}
	}
	for _, nodes := range [][]canvasCreatedNodeReceipt{{text, image}, {image}} {
		ok := receipt(nodes, []canvasCreatedEdgeReceipt{edge})
		target, err := resolveCanvasImage(grant, call, ok)
		require.NoError(t, err)
		require.Equal(t, domain.CanvasImageTarget{CanvasID: board, PromptNodeID: prompt, NodeID: frame, ReceiptID: ok.ReceiptID, Revision: 3, CommitSeq: 7}, target)
	}
	for name, mutate := range map[string]func(*domain.CallReceipt){
		"foreign run":        func(r *domain.CallReceipt) { r.RootRunID = uuid.New() },
		"another submission": func(r *domain.CallReceipt) { r.SubmissionID = uuid.New() },
		"different call":     func(r *domain.CallReceipt) { r.Call.CallID = uuid.NewString() },
		"another tool":       func(r *domain.CallReceipt) { r.Name = "patch_nodes" },
		"unconfirmed":        func(r *domain.CallReceipt) { r.Status = "pending" },
		"no receipt":         func(r *domain.CallReceipt) { r.ReceiptID = uuid.Nil },
		"billable":           func(r *domain.CallReceipt) { r.CostMicros = 1 },
		"different canvas": func(r *domain.CallReceipt) {
			r.Result = []byte(strings.Replace(string(r.Result), board.String(), uuid.NewString(), 1))
		},
		"zero sequence": func(r *domain.CallReceipt) {
			r.Result = []byte(strings.Replace(string(r.Result), `"commit_seq":"7"`, `"commit_seq":"0"`, 1))
		},
		"missing link": func(r *domain.CallReceipt) { *r = receipt([]canvasCreatedNodeReceipt{image}, nil) },
		"split targets": func(r *domain.CallReceipt) {
			*r = receipt([]canvasCreatedNodeReceipt{image}, []canvasCreatedEdgeReceipt{edge, edge})
		},
		"wrong prompt": func(r *domain.CallReceipt) {
			other := uuid.New()
			draft := image
			draft.PromptNodeID = &other
			*r = receipt([]canvasCreatedNodeReceipt{draft}, []canvasCreatedEdgeReceipt{edge})
		},
		"not a draft": func(r *domain.CallReceipt) {
			draft := image
			draft.PromptNodeID = nil
			*r = receipt([]canvasCreatedNodeReceipt{draft}, []canvasCreatedEdgeReceipt{edge})
		},
		"reverse": func(r *domain.CallReceipt) {
			back := edge
			back.SourceNodeID, back.TargetNodeID = frame, prompt
			*r = receipt([]canvasCreatedNodeReceipt{text, image}, []canvasCreatedEdgeReceipt{back})
		},
		"duplicate frames": func(r *domain.CallReceipt) {
			*r = receipt([]canvasCreatedNodeReceipt{image, image}, []canvasCreatedEdgeReceipt{edge})
		},
	} {
		t.Run(name, func(t *testing.T) {
			bad := receipt([]canvasCreatedNodeReceipt{text, image}, []canvasCreatedEdgeReceipt{edge})
			mutate(&bad)
			target, err := resolveCanvasImage(grant, call, bad)
			require.Error(t, err)
			require.Equal(t, domain.CanvasImageTarget{}, target)
		})
	}
}
