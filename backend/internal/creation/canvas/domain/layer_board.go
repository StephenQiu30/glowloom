package domain

import (
	"encoding/json"
	"unicode/utf8"

	"github.com/google/uuid"
)

// A compositing board is a group whose ordered image placements pin project media
// through editor.files. The board contains no read grants or storage locations.
func validLayerBoard(node Node, raw json.RawMessage) bool {
	if node.NodeType != NodeTypeGroup || node.RefID != nil {
		return false
	}
	type rect struct{ X, Y, Width, Height float64 }
	type placement struct {
		Crop     *rect   `json:"crop"`
		Key      string  `json:"key"`
		Name     string  `json:"name"`
		X        float64 `json:"x"`
		Y        float64 `json:"y"`
		Width    float64 `json:"width"`
		Height   float64 `json:"height"`
		Rotation float64 `json:"rotation"`
	}
	var board struct {
		Version     int               `json:"version"`
		Width       int               `json:"width"`
		Height      int               `json:"height"`
		Mode        string            `json:"mode"`
		Prompt      string            `json:"prompt"`
		Images      []placement       `json:"images"`
		Annotations []json.RawMessage `json:"annotations"`
	}
	if json.Unmarshal(raw, &board) != nil || board.Version != 1 || board.Width < 1 || board.Width > 4096 || board.Height < 1 || board.Height > 4096 || board.Mode != "fusion" && board.Mode != "merge" || utf8.RuneCountInString(board.Prompt) > 4000 || board.Images == nil || len(board.Images) > 64 || board.Annotations == nil || len(board.Annotations) > 128 {
		return false
	}
	files := node.Config.Editor.Files
	if len(files) != len(board.Images) {
		return false
	}
	keys := map[string]bool{}
	for _, image := range board.Images {
		if _, err := uuid.Parse(image.Key); err != nil || keys[image.Key] || image.Width <= 0 || image.Height <= 0 || utf8.RuneCountInString(image.Name) > 1024 {
			return false
		}
		if c := image.Crop; c != nil && (c.X < 0 || c.Y < 0 || c.Width <= 0 || c.Height <= 0 || c.X+c.Width > 1.000001 || c.Y+c.Height > 1.000001) {
			return false
		}
		keys[image.Key] = true
	}
	for _, f := range files {
		if f.Purpose != "REFERENCE" || !keys[f.ReferenceKey] {
			return false
		}
		delete(keys, f.ReferenceKey)
	}
	return len(keys) == 0 && validLayerAnnotations(board.Annotations)
}
