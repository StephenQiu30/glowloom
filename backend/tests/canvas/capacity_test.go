package canvas_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

func TestGraphCapacityAndCommandBatches(t *testing.T) {
	text := "test"
	nodes := make([]domain.Node, 10001)
	for i := range nodes {
		nodes[i] = domain.Node{ID: uuid.New(), NodeType: domain.NodeTypeText, NodeAction: domain.NodeActionResource, Title: "node", Config: domain.NodeConfig{Text: &text}, ContentVersion: 1}
	}
	doc := domain.Document{Nodes: nodes[:9999]}
	full, err := domain.Apply(doc, []domain.Command{{Type: "AddNodes", Nodes: nodes[9999:10000]}})
	if err != nil || len(full.Nodes) != 10000 {
		t.Fatalf("reaching capacity: %d nodes, %v", len(full.Nodes), err)
	}
	if err := domain.ValidateGraph(full); err != nil {
		t.Fatal(err)
	}
	if _, err := domain.Apply(full, []domain.Command{{Type: "AddNodes", Nodes: nodes[10000:]}}); !errors.Is(err, domain.ErrInvalidCommand) {
		t.Fatalf("accepted node 10001: %v", err)
	}
	if err := domain.ValidateGraph(domain.Document{Nodes: nodes}); !errors.Is(err, domain.ErrInvalidCommand) {
		t.Errorf("loaded oversized graph: %v", err)
	}
	if _, err := domain.Apply(domain.Document{}, []domain.Command{{Type: "AddNodes", Nodes: nodes[:2001]}}); !errors.Is(err, domain.ErrInvalidCommand) {
		t.Errorf("single-command batch limit: %v", err)
	}
	if _, err := domain.ApplyOperations(full, make([]domain.Operation, 101)); err == nil || !strings.Contains(err.Error(), "operation_limit") {
		t.Errorf("operation limit: %v", err)
	}
	full.Edges = make([]domain.Edge, 4001)
	for i := range full.Edges {
		full.Edges[i] = domain.Edge{ID: uuid.New(), EdgeType: "annotation", SourceNodeID: nodes[i].ID, TargetNodeID: nodes[i+1].ID}
	}
	if err := domain.ValidateGraph(full); !errors.Is(err, domain.ErrInvalidCommand) {
		t.Errorf("accepted 4001 edges: %v", err)
	}
	full.Edges = full.Edges[:4000]
	if err := domain.ValidateGraph(full); err != nil {
		t.Fatalf("4000 edges: %v", err)
	}
	text = strings.Repeat("a", 1000)
	if err := domain.ValidateDocumentCapacity(full); err == nil {
		t.Error("document byte limit ignored")
	}
}
