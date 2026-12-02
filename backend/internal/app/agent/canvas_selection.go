package agent

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

type canvasSelection struct {
	CanvasID  uuid.UUID       `json:"canvas_id"`
	Revision  canvas.Revision `json:"revision"`
	CommitSeq canvas.Revision `json:"commit_seq"`
	NodeIDs   []uuid.UUID     `json:"node_ids"`
}

func selectedCanvasNodes(ctx context.Context, tx *gorm.DB, scope domain.Scope, _ uuid.UUID, raw json.RawMessage) (any, error) {
	var pin canvasSelection
	if err := decode(raw, &pin); err != nil {
		return nil, err
	}
	if scope.CanvasID == nil || pin.CanvasID != *scope.CanvasID || len(pin.NodeIDs) < 1 || len(pin.NodeIDs) > 32 {
		return nil, domain.ErrInvalid
	}
	state, err := canvasStore(tx).LoadYjs(ctx, app.Principal(scope), pin.CanvasID)
	if err != nil {
		return nil, err
	}
	if state.Document.ProjectID != scope.ProjectID {
		return nil, domain.ErrNotFound
	}
	if int64(pin.Revision) != state.CommandDocument.Revision || int64(pin.CommitSeq) != int64(state.CommitSeq) {
		return nil, domain.ErrConflict
	}
	shots, err := readDraftShots(tx, pin.CanvasID, pin.NodeIDs)
	if err != nil {
		return nil, err
	}
	byID := make(map[uuid.UUID]canvasdomain.Node, len(state.CommandDocument.Nodes))
	for _, node := range state.CommandDocument.Nodes {
		byID[node.ID] = node
	}
	nodes := make([]map[string]any, 0, len(pin.NodeIDs))
	for _, id := range pin.NodeIDs {
		node, ok := byID[id]
		if !ok {
			return nil, domain.ErrNotFound
		}
		delete(byID, id)
		item := map[string]any{"node_id": id, "title": node.Title, "kind": node.NodeType, "content_version": canvas.Revision(node.ContentVersion), "text": selectedNodeText(node)}
		if shots[id] {
			item["shot_id"] = draftShotID(id)
			fields := map[string]string{}
			for field := range shotFieldLabels {
				if value, _, _, err := shotFieldValue(node.Config, field, nil); err == nil {
					fields[field] = value
				}
			}
			item["fields"] = fields
		}
		nodes = append(nodes, item)
	}
	return map[string]any{"selection": pin, "nodes": nodes}, nil
}

type selectedTextNode struct {
	Text    string             `json:"text"`
	Content []selectedTextNode `json:"content"`
}

func selectedNodeText(node canvasdomain.Node) string {
	var document struct {
		Content selectedTextNode `json:"content"`
	}
	var text strings.Builder
	if node.Config.Text != nil {
		text.WriteString(*node.Config.Text)
	} else if json.Unmarshal(node.Config.RichText, &document) == nil {
		var appendText func(selectedTextNode)
		appendText = func(part selectedTextNode) {
			if text.Len() >= 8000 {
				return
			}
			text.WriteString(part.Text)
			for _, child := range part.Content {
				appendText(child)
			}
		}
		for _, part := range document.Content.Content {
			if text.Len() > 0 {
				text.WriteByte('\n')
			}
			appendText(part)
			if text.Len() >= 8000 {
				break
			}
		}
	}
	chars := []rune(text.String())
	if len(chars) > 2000 {
		return string(chars[:2000]) + "…"
	}
	return string(chars)
}
