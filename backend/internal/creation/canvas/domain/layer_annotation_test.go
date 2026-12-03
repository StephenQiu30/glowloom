package domain

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestLayerAnnotationGeometry(t *testing.T) {
	pen := json.RawMessage(`{"kind":"pen","id":"p","color":"#ff3b30","size":0.02,"points":[{"x":0,"y":1}]}`)
	arrow := json.RawMessage(`{"kind":"arrow","id":"a","color":"#ffffff","size":0.03,"points":[{"x":0,"y":0},{"x":1,"y":1}],"style":"dashed"}`)
	text := json.RawMessage(`{"kind":"text","id":"t","color":"#000000","size":0.01,"at":{"x":0,"y":0},"text":"镜头甲"}`)
	if !validLayerAnnotations([]json.RawMessage{pen, arrow, text}) {
		t.Fatal("valid annotations rejected")
	}
	for _, row := range []string{
		strings.Replace(string(pen), `"x":0,`, "", 1), strings.Replace(string(pen), `"y":1`, `"y":2`, 1),
		strings.Replace(string(arrow), "dashed", "unknown", 1), strings.Replace(string(text), "镜头甲", "", 1),
	} {
		if validLayerAnnotations([]json.RawMessage{json.RawMessage(row)}) {
			t.Errorf("accepted %s", row)
		}
	}
	if validLayerAnnotations([]json.RawMessage{pen, pen}) {
		t.Fatal("duplicate IDs accepted")
	}
}
