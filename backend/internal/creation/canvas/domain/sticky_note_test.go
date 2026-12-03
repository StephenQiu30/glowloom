package domain

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestStickyNoteValidation(t *testing.T) {
	actor := uuid.NewString()
	node := Node{ID: uuid.New(), NodeType: NodeTypeStickyNote, NodeAction: NodeActionTool, Config: NodeConfig{Editor: &EditorConfig{SchemaVersion: 1, Parameters: &EditorParameters{Mode: "MANUAL", Values: map[string]json.RawMessage{"color": json.RawMessage(`"yellow"`), "reaction:" + actor: json.RawMessage(`["👍"]`)}}}}}
	size := float64(320)
	node.Width, node.Height, node.Title = &size, &size, "便签"
	out, err := ApplyOperations(Document{}, []Operation{{Type: "create_node", Node: &node}})
	if err != nil || len(out.Document.Nodes) != 1 {
		t.Fatalf("create note: %v", err)
	}
	stored := out.Document.Nodes[0].Config.Editor
	next := *stored
	next.Document = json.RawMessage(`{"schemaVersion":1,"content":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"第一镜","marks":[{"type":"bold"}]}]}]}}`)
	exists := true
	op := Operation{Type: "set", NodeID: node.ID, Path: []string{"config", "editor"}, Value: effectJSON(next), Expected: effectJSON(stored), ExpectedExists: &exists}
	saved, err := ApplyOperations(out.Document, []Operation{op})
	if err != nil || len(saved.Document.Nodes[0].Config.Editor.Document) == 0 {
		t.Fatalf("save note: %v", err)
	}
	if !editable(node) || ValidateGraph(Document{Nodes: []Node{node}}) != nil {
		t.Fatal("valid editable note rejected")
	}
	node.Config.Editor.Parameters.Values["reaction:"+actor] = json.RawMessage(`["👍","👍"]`)
	if validConfig(node.NodeType, node.Config) {
		t.Fatal("duplicate reaction accepted")
	}
	delete(node.Config.Editor.Parameters.Values, "reaction:"+actor)
	body := func(size int) json.RawMessage {
		b, _ := json.Marshal(map[string]any{"schemaVersion": 1, "content": richTextNode{Type: "doc", Content: []richTextNode{{Type: "paragraph", Content: []richTextNode{{Type: "text", Text: strings.Repeat("🌟", size)}}}}}})
		return b
	}
	node.Config.Editor.Document = body(stickyNoteTextLimit)
	if !validConfig(node.NodeType, node.Config) {
		t.Fatal("Unicode boundary rejected")
	}
	node.Config.Editor.Document = body(stickyNoteTextLimit + 1)
	if validConfig(node.NodeType, node.Config) {
		t.Fatal("long note accepted")
	}
	node.Config.Editor.Document = nil
	other := node
	other.ID = uuid.New()
	graph := Document{Nodes: []Node{node, other}, Edges: []Edge{{ID: uuid.New(), SourceNodeID: node.ID, TargetNodeID: other.ID, EdgeType: "annotation"}}}
	if ValidateGraph(graph) == nil {
		t.Fatal("note connection accepted")
	}
}
