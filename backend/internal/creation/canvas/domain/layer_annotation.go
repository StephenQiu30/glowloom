package domain

import (
	"encoding/json"
	"unicode/utf8"
)

type annotationPoint struct{ X, Y *float64 }

func (p annotationPoint) inBounds() bool {
	return p.X != nil && p.Y != nil && *p.X >= 0 && *p.X <= 1 && *p.Y >= 0 && *p.Y <= 1
}

// Coordinates and stroke widths are fractions of the original artboard.
func validLayerAnnotations(values []json.RawMessage) bool {
	if len(values) > 128 {
		return false
	}
	seen := make(map[string]bool, len(values))
	for _, value := range values {
		var mark struct {
			Kind, ID, Color, Text, Style string
			Size                         float64
			At                           annotationPoint
			Points                       []annotationPoint
		}
		if json.Unmarshal(value, &mark) != nil || mark.ID == "" || utf8.RuneCountInString(mark.ID) > 128 || seen[mark.ID] || mark.Size <= 0 || mark.Size > 1 {
			return false
		}
		seen[mark.ID] = true
		switch mark.Color {
		case "#ff3b30", "#ffcc00", "#34c759", "#007aff", "#000000", "#ffffff":
		default:
			return false
		}
		switch mark.Kind {
		case "text":
			if !mark.At.inBounds() || mark.Text == "" || utf8.RuneCountInString(mark.Text) > 2000 {
				return false
			}
		case "arrow":
			if len(mark.Points) != 2 || mark.Style != "solid" && mark.Style != "dashed" && mark.Style != "dotted" {
				return false
			}
		case "pen":
			if len(mark.Points) == 0 || len(mark.Points) > 256 {
				return false
			}
		default:
			return false
		}
		for _, point := range mark.Points {
			if !point.inBounds() {
				return false
			}
		}
	}
	return true
}
