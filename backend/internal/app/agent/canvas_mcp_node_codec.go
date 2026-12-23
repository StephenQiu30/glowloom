package agent

import (
	"encoding/json"
	"strings"
	"unicode/utf8"

	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

func stickyNoteDocumentJSON(text string) json.RawMessage {
	type textSpan struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	type paragraph struct {
		Type    string     `json:"type"`
		Content []textSpan `json:"content,omitempty"`
	}
	type docNode struct {
		Type    string      `json:"type"`
		Content []paragraph `json:"content"`
	}
	type richDoc struct {
		SchemaVersion int     `json:"schemaVersion"`
		Content       docNode `json:"content"`
	}
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	paragraphs := make([]paragraph, 0, len(lines))
	for _, line := range lines {
		if line == "" {
			paragraphs = append(paragraphs, paragraph{Type: "paragraph"})
		} else {
			paragraphs = append(paragraphs, paragraph{
				Type:    "paragraph",
				Content: []textSpan{{Type: "text", Text: line}},
			})
		}
	}
	if len(paragraphs) == 0 {
		paragraphs = []paragraph{{Type: "paragraph"}}
	}
	raw, _ := json.Marshal(richDoc{
		SchemaVersion: 1,
		Content: docNode{
			Type:    "doc",
			Content: paragraphs,
		},
	})
	return raw
}

func buildStickyNoteEditorConfig(text, color, fontSize string) *canvasdomain.EditorConfig {
	if color == "" {
		color = "yellow"
	}
	if fontSize == "" {
		fontSize = "auto"
	}
	colorRaw, _ := json.Marshal(color)
	fontRaw, _ := json.Marshal(fontSize)
	cfg := &canvasdomain.EditorConfig{
		SchemaVersion: 1,
		Parameters: &canvasdomain.EditorParameters{
			Mode: "MANUAL",
			Values: map[string]json.RawMessage{
				"color":    colorRaw,
				"fontSize": fontRaw,
			},
		},
	}
	if strings.TrimSpace(text) != "" {
		cfg.Document = stickyNoteDocumentJSON(text)
	}
	return cfg
}

func extractNodeTextPreview(node canvasdomain.Node, maxRunes int) string {
	var raw string
	switch {
	case node.Config.Text != nil:
		raw = *node.Config.Text
	case node.NodeType == canvasdomain.NodeTypeText && node.Config.Composer != nil:
		raw = promptText(node.Config.Composer.Document)
	case node.NodeType == canvasdomain.NodeTypeStickyNote && node.Config.Editor != nil && len(node.Config.Editor.Document) > 0:
		var doc struct {
			Content struct {
				Content []struct {
					Content []struct {
						Text string `json:"text"`
					} `json:"content"`
				} `json:"content"`
			} `json:"content"`
		}
		if json.Unmarshal(node.Config.Editor.Document, &doc) == nil {
			lines := make([]string, 0, len(doc.Content.Content))
			for _, p := range doc.Content.Content {
				var b strings.Builder
				for _, span := range p.Content {
					b.WriteString(span.Text)
				}
				lines = append(lines, b.String())
			}
			raw = strings.Join(lines, "\n")
		}
	}
	raw = strings.TrimSpace(raw)
	if maxRunes <= 0 || utf8.RuneCountInString(raw) <= maxRunes {
		return raw
	}
	runes := []rune(raw)
	return string(runes[:maxRunes]) + "…"
}

// The live editor migrates text nodes to a composer. Its storage format and
// reference bindings are independent of the plain/markdown MCP input.
func canvasTextPatchValues(config canvasdomain.NodeConfig, update canvasPatchNodeSpec) (json.RawMessage, json.RawMessage) {
	before := canvasdomain.NodeConfig{
		Text: config.Text, Format: config.Format, FormatVersion: config.FormatVersion,
		Composer: config.Composer, RichText: config.RichText,
	}
	// Match the legacy normalization used by the field's compare-and-set.
	if before.Text != nil && before.Format == "" {
		before.Format, before.FormatVersion = "plain", 1
	}
	after := before
	if before.Composer != nil {
		if update.Text != nil && *update.Text != promptText(before.Composer.Document) {
			next := *before.Composer
			next.Document = prompt.NewTextDraft(*update.Text).Document
			after.Composer, after.RichText = &next, nil
		}
	} else {
		if update.Text != nil {
			after.Text = update.Text
		}
		if update.Format != nil {
			after.Format = *update.Format
		}
	}
	expected, _ := json.Marshal(before)
	value, _ := json.Marshal(after)
	return expected, value
}
