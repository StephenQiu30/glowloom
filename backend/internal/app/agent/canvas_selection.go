package agent

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

type canvasSelection struct {
	CanvasID  uuid.UUID       `json:"canvas_id"`
	Revision  canvas.Revision `json:"revision"`
	CommitSeq canvas.Revision `json:"commit_seq"`
	NodeIDs   []uuid.UUID     `json:"node_ids"`
}

func (b *Boundary) selectedCanvasNodes(ctx context.Context, tx *gorm.DB, scope domain.Scope, _ uuid.UUID, raw json.RawMessage) (any, error) {
	var input struct {
		canvasSelection
		ReportChange bool `json:"report_change,omitempty"`
	}
	if err := decode(raw, &input); err != nil {
		return nil, err
	}
	pin := input.canvasSelection
	if scope.CanvasID == nil || pin.CanvasID != *scope.CanvasID || len(pin.NodeIDs) < 1 || len(pin.NodeIDs) > 32 {
		return nil, domain.ErrInvalid
	}
	state, err := b.production(tx).LoadYjs(ctx, app.Principal(scope), pin.CanvasID)
	if err != nil {
		return nil, err
	}
	if state.Document.ProjectID != scope.ProjectID {
		return nil, domain.ErrNotFound
	}
	if int64(pin.Revision) != state.CommandDocument.Revision || int64(pin.CommitSeq) != int64(state.CommitSeq) {
		if !input.ReportChange || pin.Revision < 1 || int64(pin.Revision) > state.CommandDocument.Revision || int64(pin.CommitSeq) > int64(state.CommitSeq) {
			return nil, domain.ErrConflict
		}
		// A stale request can ask for updated coordinates only. Content requires
		// a second authorized read of exactly the same nodes at the new version.
		live := make(map[uuid.UUID]bool, len(state.CommandDocument.Nodes))
		for _, node := range state.CommandDocument.Nodes {
			live[node.ID] = true
		}
		for _, id := range pin.NodeIDs {
			if !live[id] {
				return nil, domain.ErrNotFound
			}
			delete(live, id)
		}
		pin.Revision = canvas.Revision(state.CommandDocument.Revision)
		pin.CommitSeq = state.CommitSeq
		return map[string]any{"state": "source_changed", "selection": pin}, nil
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
		if ratio := selectedAspect(node); selectedRatio.MatchString(ratio) {
			item["aspect_ratio"] = ratio
		}
		if node.RefType == canvasdomain.RefTypeMediaAsset && node.RefID != nil {
			item["media_asset_id"] = *node.RefID
		}
		if editor := node.Config.Editor; editor != nil && len(editor.Files) > 0 {
			item["files"] = editor.Files
		}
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

var selectedRatio = regexp.MustCompile(`^[1-9][0-9]?(?:\.[0-9]{1,2})?:[1-9][0-9]?$`)

// Publish only the creator's display ratio. Editor fields and raw draft
// parameters can contain unrelated, private configuration.
func selectedAspect(n canvasdomain.Node) string {
	cfg := n.Config
	read := func(params map[string]json.RawMessage) string {
		for _, k := range []string{"aspect_ratio", "ratio"} {
			if raw := params[k]; len(raw) > 0 {
				var s string
				if json.Unmarshal(raw, &s) == nil {
					return s
				}
			}
		}
		return ""
	}
	if cfg.Editor != nil && cfg.Editor.Parameters != nil {
		if v := read(cfg.Editor.Parameters.ModelParameters); v != "" {
			return v
		}
	}
	if cfg.Generation != nil {
		var params map[string]json.RawMessage
		if json.Unmarshal(cfg.Generation.Params, &params) == nil {
			return read(params)
		}
	}
	if cfg.Draft != nil {
		if c := cfg.Draft.Composer; c != nil {
			for _, k := range []string{"aspect_ratio", "ratio"} {
				if s, ok := c.Params[k].(string); ok && s != "" {
					return s
				}
			}
		}
		return cfg.Draft.AspectRatio
	}
	return ""
}

type selectedTextNode struct {
	Type    string             `json:"type"`
	Text    string             `json:"text"`
	Content []selectedTextNode `json:"content"`
}

func selectedNodeText(node canvasdomain.Node) string {
	var document struct {
		Content selectedTextNode `json:"content"`
	}
	var text strings.Builder
	config := node.Config
	richText := config.RichText
	if config.Editor != nil && len(config.Editor.Document) > 0 {
		richText = config.Editor.Document
	}
	composer := config.Composer
	if composer == nil && config.Draft != nil {
		composer = config.Draft.Composer
	}
	switch {
	case len(richText) > 0 && json.Unmarshal(richText, &document) == nil && len(document.Content.Content) > 0:
		var appendText func(selectedTextNode)
		appendText = func(part selectedTextNode) {
			if text.Len() >= 8000 {
				return
			}
			if part.Type == "hardBreak" {
				text.WriteByte('\n')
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
	case config.Text != nil:
		text.WriteString(*config.Text)
	case composer != nil:
		text.WriteString(promptText(composer.Document))
	case config.Draft != nil:
		text.WriteString(config.Draft.Prompt)
	case config.Generation != nil:
		text.WriteString(config.Generation.Prompt)
	case config.Subject != nil && config.Subject.Local != nil:
		text.WriteString(config.Subject.Local.Description)
	}
	chars := []rune(text.String())
	if len(chars) > 2000 {
		return string(chars[:2000]) + "…"
	}
	return string(chars)
}

func promptText(doc promptdomain.Document) string {
	var text strings.Builder
	for i, paragraph := range doc.Content {
		if i > 0 {
			text.WriteByte('\n')
		}
		for _, inline := range paragraph.Content {
			switch inline.Type {
			case "text":
				text.WriteString(inline.Text)
			case "hardBreak":
				text.WriteByte('\n')
			}
		}
	}
	return text.String()
}
