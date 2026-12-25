package domain

import (
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

// CheckQuote validates the exact field and Unicode scalar slice. A quotation
// from a neighboring scene or a byte/UTF-16 offset must never pass silently.
func (l SceneLine) CheckQuote(q SceneQuote) bool {
	value := l.Text
	switch q.Field {
	case "speaker":
		value = l.Speaker
	case "text":
	default:
		return false
	}
	if l.Key != q.LineKey || q.Start < 0 || q.End <= q.Start || q.End-q.Start > 360 || strings.TrimSpace(q.Text) == "" || !utf8.ValidString(q.Text) {
		return false
	}
	text := []rune(value)
	return q.End <= len(text) && string(text[q.Start:q.End]) == q.Text
}

type occurrenceKey struct {
	subject, object               uuid.UUID
	relation, polarity, narrative string
}

func (idx SubjectIndex) validRelation(f OccurrenceDecision) bool {
	if subject, ok := idx.Entries[f.SubjectID]; !ok || subject.Kind != f.Kind {
		return false
	}
	if !slices.Contains([]string{"present", "flashback", "dream", "plan"}, f.Narrative) || f.Polarity != "positive" && f.Polarity != "negative" {
		return false
	}
	switch f.Relation {
	case "visible", "mentioned":
		return f.ObjectID == nil
	case "voice":
		return f.Kind == "character" && f.ObjectID == nil
	case "parent_of", "siblings", "spouse", "allies", "opposes", "betrays", "deceives", "protects", "shield_motive", "revenge_motive", "impersonates", "identity_reveal":
		return f.Kind == "character" && f.ObjectID != nil && *f.ObjectID != f.SubjectID && idx.Entries[*f.ObjectID].Kind == "character"
	case "holds", "uses", "hands_over", "learns":
		if f.Kind != "character" || f.ObjectID == nil || *f.ObjectID == f.SubjectID {
			return false
		}
		obj, ok := idx.Entries[*f.ObjectID]
		return ok && (obj.Kind == "prop" || f.Relation == "learns")
	default:
		return false
	}
}

// ValidateSceneDecision requires explicit enumeration even for empty scenes.
// Coverage is independent of the count of characters the author confirmed.
func (idx SubjectIndex) ValidateSceneDecision(scene StructureScene, d SceneDecision) error {
	if len(d.Facts) > 512 || d.Reviewed == nil || d.Facts == nil {
		return ErrInvalidStructure
	}
	switch d.Status {
	case "verified", "pending":
		if d.Reason != "" {
			return ErrInvalidStructure
		}
	case "failed":
		if !slices.Contains([]string{"ambiguous_identity", "incomplete_source", "missing_subject", "parse_failed"}, d.Reason) {
			return ErrInvalidStructure
		}
	default:
		return ErrInvalidStructure
	}
	byKey := map[uuid.UUID]SceneLine{}
	for _, line := range SceneLines(scene) {
		byKey[line.Key] = line
	}
	checked := map[uuid.UUID]bool{}
	for _, id := range d.Reviewed {
		if _, ok := byKey[id]; !ok || checked[id] {
			return ErrInvalidStructure
		}
		checked[id] = true
	}
	if d.Status == "verified" && len(checked) != len(byKey) {
		return ErrInvalidStructure
	}
	confirmed := false
	seen := map[occurrenceKey]bool{}
	for _, f := range d.Facts {
		if !idx.validRelation(f) || len(f.Quotes) == 0 || len(f.Quotes) > 24 {
			return ErrInvalidStructure
		}
		k := occurrenceKey{subject: f.SubjectID, relation: f.Relation, polarity: f.Polarity, narrative: f.Narrative}
		if f.ObjectID != nil {
			k.object = *f.ObjectID
		}
		if seen[k] {
			return ErrInvalidStructure
		}
		seen[k] = true
		evidence := map[SceneQuote]bool{}
		for _, q := range f.Quotes {
			if evidence[q] || !checked[q.LineKey] || !byKey[q.LineKey].CheckQuote(q) {
				return ErrInvalidStructure
			}
			evidence[q] = true
		}
		if !f.Rejected {
			confirmed = true
		}
	}
	if d.EmptyScene != (d.Status == "verified" && !confirmed) {
		return ErrInvalidStructure
	}
	return nil
}
