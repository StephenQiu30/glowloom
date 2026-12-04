package domain

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
)

func TestLayerBoardPinsOnlyNamedProjectImageReferences(t *testing.T) {
	layer := uuid.NewString()
	c := &EditorConfig{SchemaVersion: 1, Parameters: &EditorParameters{Values: map[string]json.RawMessage{"layerBoard": json.RawMessage(`{"version":1,"width":320,"height":240,"mode":"merge","prompt":"","images":[{"key":"` + layer + `","name":"测试","x":0.5,"y":0.5,"width":1,"height":1,"rotation":0,"flipX":false,"flipY":false,"hidden":false}],"annotations":[]}`)}}, Files: []EditorFileReference{{ReferenceKey: layer, FileID: uuid.New(), Version: "1", Purpose: "REFERENCE"}}}
	n := Node{NodeType: NodeTypeGroup, Config: NodeConfig{Editor: c}}
	if !validEditor(c) || !validEditorFiles(n) {
		t.Fatal("valid layer board rejected")
	}
	n.NodeType = NodeTypeImage
	if validEditorFiles(n) {
		t.Fatal("layer file accepted on image node")
	}
	n.NodeType = NodeTypeGroup
	c.Files[0].ReferenceKey = uuid.NewString()
	if validEditorFiles(n) {
		t.Fatal("unbound layer accepted")
	}
	c.Files = nil
	if validEditorFiles(n) {
		t.Fatal("missing project image accepted")
	}
}
