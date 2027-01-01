package domain

import (
	"encoding/json"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

// ReviewParser identifies the rules used to derive candidates. A change never
// upgrades a dictionary hit to an author decision.
const ReviewParser = "scene-review-v1"

// SceneSubject is the projection of one active, confirmed project identity.
type SceneSubject struct {
	ID        uuid.UUID `json:"id"`
	Kind      string    `json:"kind"`
	Name      string    `json:"name"`
	VersionID uuid.UUID `json:"version_id"`
	Aliases   []string  `json:"aliases,omitempty"`
}

// SceneQuote uses Unicode scalar offsets within the indicated structure field.
// The enclosing item's version-level source span is separate: manual edits can
// change the length and even the wording. A quote never invents a raw offset.
type SceneQuote struct {
	LineKey uuid.UUID `json:"line_key"`
	Field   string    `json:"field"`
	Start   int       `json:"start"`
	End     int       `json:"end"`
	Text    string    `json:"text"`
}

// OccurrenceDecision attaches one or more exact excerpts to one human decision.
// Uses, possession, handoff and knowledge are independent directed statements.
type OccurrenceDecision struct {
	Kind      string       `json:"kind"`
	SubjectID uuid.UUID    `json:"subject_id"`
	Relation  string       `json:"relation"`
	ObjectID  *uuid.UUID   `json:"object_id,omitempty"`
	Narrative string       `json:"narrative"`
	Polarity  string       `json:"polarity"`
	Rejected  bool         `json:"rejected"`
	Quotes    []SceneQuote `json:"quotes"`
}

// SceneDecision is a complete replacement in the exact observed revision.
type SceneDecision struct {
	Status     string               `json:"status"`
	Reason     string               `json:"reason"`
	EmptyScene bool                 `json:"empty_scene"`
	Reviewed   []uuid.UUID          `json:"reviewed"`
	Facts      []OccurrenceDecision `json:"facts"`
}

// SceneLine includes the scene heading, every action and every kind of dialogue.
type SceneLine struct {
	Key     uuid.UUID  `json:"key"`
	Type    string     `json:"type"`
	Speaker string     `json:"speaker,omitempty"`
	Text    string     `json:"text"`
	Start   int        `json:"source_start"`
	End     int        `json:"source_end"`
	BoundID *uuid.UUID `json:"bound_id,omitempty"`
}

// SceneLines uses the scene key for a heading and the stable item key elsewhere.
func SceneLines(scene StructureScene) []SceneLine {
	end := scene.End
	if len(scene.Items) > 0 {
		end = scene.Items[0].Start
	}
	lines := []SceneLine{{Key: scene.Key, Type: "heading", Text: scene.Heading, Start: scene.Start, End: end}}
	for _, v := range scene.Items {
		typ := string(v.Type)
		if v.Type == StructureItemTypeDialogue {
			typ = string(v.Kind)
		}
		lines = append(lines, SceneLine{Key: v.Key, Type: typ, Text: v.Content, Start: v.Start, End: v.End, Speaker: v.Speaker, BoundID: v.CharacterID})
	}
	return lines
}

// SceneMatch is a location, not evidence of visibility. Equal names stay together.
type SceneMatch struct {
	Quote      SceneQuote  `json:"quote"`
	Candidates []uuid.UUID `json:"candidates"`
}

// SubjectIndex is initialized once per authorized read. A compact lookup by
// first rune avoids rescanning the whole dictionary for every script line.
type SubjectIndex struct {
	Entries   map[uuid.UUID]SceneSubject
	labels    map[rune][]string
	ids       map[string][]uuid.UUID
	shortCues map[string][]uuid.UUID
}

// Fold one rune to one rune so quotation offsets always index the original.
func subjectKey(text string) string {
	return strings.Map(func(r rune) rune {
		if r == '’' {
			return '\''
		}
		return unicode.ToLower(r)
	}, text)
}

func latinWord(r rune) bool {
	return unicode.Is(unicode.Latin, r) || unicode.IsDigit(r) || r == '_'
}

func isLatinName(value string) bool {
	for _, r := range value {
		if !unicode.Is(unicode.Latin, r) && !strings.ContainsRune("-'’", r) {
			return false
		}
	}
	return utf8.RuneCountInString(value) >= 2
}

// IndexSubjects rejects collisions between stable IDs and keeps ambiguous labels.
func IndexSubjects(subjects []SceneSubject) (SubjectIndex, error) {
	idx := SubjectIndex{Entries: map[uuid.UUID]SceneSubject{}, labels: map[rune][]string{}, ids: map[string][]uuid.UUID{}, shortCues: map[string][]uuid.UUID{}}
	for _, v := range subjects {
		if v.ID == uuid.Nil || v.VersionID == uuid.Nil || v.Name == "" || idx.Entries[v.ID].ID != uuid.Nil || !slices.Contains([]string{"character", "location", "prop"}, v.Kind) {
			return SubjectIndex{}, ErrInvalidStructure
		}
		idx.Entries[v.ID] = v
		// Screenplays often use only the given name in dialogue cues. Keep
		// this separate from confirmed aliases and from ordinary prose.
		if parts := strings.Fields(v.Name); v.Kind == "character" && len(parts) >= 2 && len(parts) <= 3 && isLatinName(parts[0]) {
			first := subjectKey(parts[0])
			idx.shortCues[first] = append(idx.shortCues[first], v.ID)
		}
		for _, label := range append([]string{v.Name}, v.Aliases...) {
			label = subjectKey(strings.TrimSpace(label))
			if label == "" {
				continue
			}
			idx.addLabel(label, v.ID)
		}
	}
	// Only expand the spelling of a labelled prop, never a bare actor in
	// prose. Resolve the owner against this edition, after indexing all
	// names. Two competing prop IDs remain ambiguous under both spellings.
	for _, v := range subjects {
		if v.Kind != "prop" {
			continue
		}
		owner, noun, ok := strings.Cut(subjectKey(v.Name), "'s ")
		if !ok || owner == "" || noun == "" || strings.Contains(noun, "'s ") {
			continue
		}
		short, _, _ := strings.Cut(owner, " ")
		candidates := idx.shortCues[short]
		if len(candidates) != 1 || nonOwner.MatchString(short) {
			continue
		}
		id := candidates[0]
		full := subjectKey(idx.Entries[id].Name)
		if len(idx.ids[full]) != 1 || len(idx.ids[short]) > 0 && (len(idx.ids[short]) != 1 || idx.ids[short][0] != id) {
			continue
		}
		switch owner {
		case short:
			idx.addLabel(full+"'s "+noun, v.ID)
		case full:
			idx.addLabel(short+"'s "+noun, v.ID)
		}
	}
	return idx, nil
}

func (idx SubjectIndex) addLabel(label string, id uuid.UUID) {
	first, _ := utf8.DecodeRuneInString(label)
	if _, exists := idx.ids[label]; !exists {
		idx.labels[first] = append(idx.labels[first], label)
	}
	if !slices.Contains(idx.ids[label], id) {
		idx.ids[label] = append(idx.ids[label], id)
	}
}

// Matches includes overlapping names, all aliases, and unbound speaker text.
// Scalar positions are counted as the string is scanned, never via byte offsets.
func (idx SubjectIndex) Matches(line SceneLine) []SceneMatch {
	var out []SceneMatch
	for _, field := range []string{"speaker", "text"} {
		value := line.Text
		if field == "speaker" {
			value = line.Speaker
			if name, ids, inferred := idx.speakerCandidates(value); inferred {
				prefix := strings.TrimSpace(value)
				start := utf8.RuneCountInString(value) - utf8.RuneCountInString(strings.TrimLeftFunc(value, unicode.IsSpace))
				length := utf8.RuneCountInString(name)
				out = append(out, SceneMatch{Quote: SceneQuote{LineKey: line.Key, Field: field, Start: start, End: start + length, Text: string([]rune(prefix)[:length])}, Candidates: ids})
			}
		}
		original := []rune(value)
		folded := subjectKey(value)
		offset := 0
		for pos, first := range folded {
			for _, label := range idx.labels[first] {
				if !strings.HasPrefix(folded[pos:], label) {
					continue
				}
				end := offset + utf8.RuneCountInString(label)
				// Do not turn "Ray" in "Gray" into a separate character.
				if offset > 0 && latinWord(first) && latinWord(original[offset-1]) || end < len(original) && latinWord(original[end-1]) && latinWord(original[end]) {
					continue
				}
				out = append(out, SceneMatch{Quote: SceneQuote{LineKey: line.Key, Field: field, Start: offset, End: end, Text: string(original[offset:end])}, Candidates: idx.ids[label]})
			}
			offset++
		}
	}
	return out
}

// ReviewContext excludes visual versions and absolute positions. Moving the same
// text in a new structure can safely rebind its spans. Changed content, names,
// bindings, ambiguous candidates or relevant identity loss require a review.
func (idx SubjectIndex) ReviewContext(scene StructureScene, decision SceneDecision) string {
	lines := SceneLines(scene)
	refs := map[uuid.UUID]SceneSubject{}
	for i, line := range lines {
		lines[i].Start, lines[i].End = 0, 0
		if line.BoundID != nil {
			refs[*line.BoundID] = idx.Entries[*line.BoundID]
		}
		for _, hit := range idx.Matches(line) {
			for _, id := range hit.Candidates {
				refs[id] = idx.Entries[id]
			}
		}
	}
	for _, v := range decision.Facts {
		refs[v.SubjectID] = idx.Entries[v.SubjectID]
		if v.ObjectID != nil {
			refs[*v.ObjectID] = idx.Entries[*v.ObjectID]
		}
	}
	for k, v := range refs {
		v.VersionID = uuid.Nil
		refs[k] = v
	}
	data, _ := json.Marshal([]any{ReviewParser, scene.SeqNo, scene.LocationText, scene.TimeOfDay, lines, refs})
	return ContentSHA(data)
}

// StructureLineID is shared with the versioned script evidence projection.
func StructureLineID(structure, scene, line uuid.UUID) uuid.UUID {
	return uuid.NewSHA1(structure, []byte("line/"+scene.String()+"/"+line.String()))
}
