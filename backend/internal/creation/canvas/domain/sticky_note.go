package domain

import (
	"encoding/json"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

const stickyNoteTextLimit = 2000

func validStickyNote(config NodeConfig) bool {
	editor := config.Editor
	config.Editor = nil
	if editor == nil || string(effectJSON(config)) != "{}" || !validEditor(editor) || len(editor.Files) != 0 {
		return false
	}
	p := editor.Parameters
	if p == nil || p.Mode != "MANUAL" || p.Agent != nil || p.ModelSelection != nil || len(p.ModelParameters) != 0 || p.ModelParameterSchemaID != "" {
		return false
	}
	for key, value := range p.Values {
		var text string
		switch key {
		case "color":
			if json.Unmarshal(value, &text) != nil || !slices.Contains([]string{"neutral", "cyan", "indigo", "purple", "orange", "yellow"}, text) {
				return false
			}
		case "fontSize":
			if json.Unmarshal(value, &text) != nil || !slices.Contains([]string{"auto", "small", "body", "title", "large"}, text) {
				return false
			}
		case "author":
			if json.Unmarshal(value, &text) != nil || utf8.RuneCountInString(text) > 256 {
				return false
			}
		case "showAuthor":
			if string(value) != "true" && string(value) != "false" {
				return false
			}
		default:
			id, ok := strings.CutPrefix(key, "reaction:")
			actor, err := uuid.Parse(id)
			if !ok || err != nil || actor == uuid.Nil || actor.String() != id {
				return false
			}
			var emojis []string
			if json.Unmarshal(value, &emojis) != nil || len(emojis) == 0 || len(emojis) > 6 {
				return false
			}
			for i, emoji := range emojis {
				if !slices.Contains([]string{"👍", "❤️", "🔥", "🎉", "✅", "🚀"}, emoji) || slices.Contains(emojis[:i], emoji) {
					return false
				}
			}
		}
	}
	if len(editor.Document) == 0 {
		return true
	}
	var doc struct{ Content richTextNode }
	if json.Unmarshal(editor.Document, &doc) != nil {
		return false
	}
	var length int
	for i, p := range doc.Content.Content {
		if p.Type != "paragraph" {
			return false
		}
		if i > 0 {
			length++
		}
		for _, span := range p.Content {
			switch span.Type {
			case "hardBreak":
				length++
			case "text":
				length += utf8.RuneCountInString(span.Text)
			default:
				return false
			}
			for _, mark := range span.Marks {
				if !slices.Contains([]string{"bold", "italic", "strike", "underline"}, mark.Type) {
					return false
				}
			}
		}
	}
	return length <= stickyNoteTextLimit
}
