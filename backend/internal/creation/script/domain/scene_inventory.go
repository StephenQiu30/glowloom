package domain

import (
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

// SourceLine is an exact non-blank slice of an adopted episode. Suggested
// classifications never create identities or constitute a presence decision.
type SourceLine struct {
	Key       uuid.UUID `json:"key"`
	Text      string    `json:"text"`
	Start     int       `json:"start"`
	End       int       `json:"end"`
	Suggested string    `json:"suggested"`
}

// LineChoice can change classification only, never the source text or span.
type LineChoice struct {
	Key  uuid.UUID `json:"key"`
	Type string    `json:"type"`
}

var sceneHeading = regexp.MustCompile(`^(第[〇零一二三四五六七八九十百两0-9]+场|场景[：: 0-9]|(?i:INT\.|EXT\.|INT/EXT\.)|[0-9]+-[0-9]+[ .、])`)

func suggestLine(value string) string {
	if sceneHeading.MatchString(value) {
		return "heading"
	}
	prefix, _, ok := splitSpeech(value)
	if !ok {
		return "action"
	}
	switch {
	case strings.Contains(prefix, "内心") || strings.Contains(strings.ToUpper(prefix), "（OS）"):
		return "inner"
	case strings.Contains(prefix, "旁白") || strings.Contains(prefix, "画外") || strings.Contains(prefix, "电话"):
		return "voiceover"
	default:
		return "dialogue"
	}
}

func splitSpeech(value string) (string, string, bool) {
	i := strings.IndexAny(value, "：:")
	if i <= 0 || utf8.RuneCountInString(value[:i]) > 32 {
		return "", value, false
	}
	_, size := utf8.DecodeRuneInString(value[i:])
	name, body := strings.TrimSpace(value[:i]), strings.TrimSpace(value[i+size:])
	return name, body, name != "" && body != ""
}

// EpisodeLines retains canonical positions including blank line and CRLF gaps.
func EpisodeLines(ep Episode, text string) ([]SourceLine, error) {
	body, err := ScalarSlice(text, ep.Start, ep.End)
	if err != nil {
		return nil, err
	}
	return AnalyzeEpisodeBody(ep, body)
}

// AnalyzeEpisodeBody consumes a single span of a verified, already decoded book.
func AnalyzeEpisodeBody(ep Episode, body string) ([]SourceLine, error) {
	if ep.Start < 0 || ep.End-ep.Start != utf8.RuneCountInString(body) {
		return nil, ErrInvalidSpan
	}
	lines := []SourceLine{}
	offset := ep.Start
	for raw := range strings.SplitAfterSeq(body, "\n") {
		value := strings.TrimSpace(raw)
		if value != "" {
			start := offset + utf8.RuneCountInString(raw) - utf8.RuneCountInString(strings.TrimLeftFunc(raw, unicode.IsSpace))
			key := uuid.NewSHA1(ep.ID, []byte("source/"+strconv.Itoa(start)))
			lines = append(lines, SourceLine{Key: key, Text: value, Start: start, End: start + utf8.RuneCountInString(value), Suggested: suggestLine(value)})
		}
		offset += utf8.RuneCountInString(raw)
	}
	if len(lines) == 0 {
		return nil, ErrInvalidStructure
	}
	return lines, nil
}

// ClassifyEpisode enumerates exactly the verified line set, in source order.
// A leading action belongs to an untitled scene; it is never silently dropped.
func ClassifyEpisode(ep Episode, lines []SourceLine, choices []LineChoice) (StructureDocument, error) {
	var doc StructureDocument
	if len(lines) != len(choices) || len(lines) == 0 {
		return doc, ErrInvalidStructure
	}
	for i, v := range lines {
		if v.Key != choices[i].Key {
			return StructureDocument{}, ErrInvalidStructure
		}
		typ := choices[i].Type
		if i == 0 || typ == "heading" {
			scene := StructureScene{Key: uuid.NewSHA1(v.Key, []byte("scene")), Start: v.Start, End: v.End, SeqNo: len(doc.Scenes) + 1, Items: []StructureItem{}}
			if typ == "heading" {
				scene.Heading = v.Text
			}
			doc.Scenes = append(doc.Scenes, scene)
			if typ == "heading" {
				continue
			}
		}
		scene := &doc.Scenes[len(doc.Scenes)-1]
		line := StructureItem{Key: v.Key, Type: StructureItemTypeAction, Content: v.Text, Start: v.Start, End: v.End}
		switch typ {
		case "action":
		case "dialogue", "voiceover", "inner":
			line.Type = StructureItemTypeDialogue
			line.Kind = DialogueKind(typ)
			if prefix, body, ok := splitSpeech(v.Text); ok {
				line.Speaker = prefix
				line.Content = body
			}
		default:
			return StructureDocument{}, ErrInvalidStructure
		}
		scene.Items = append(scene.Items, line)
		scene.End = v.End
	}
	return doc, doc.Validate(ep.Start, ep.End)
}

// RestoreLineChoices refuses to flatten a hand-edited structure. Only a full
// reconstruction with identical keys, content and bindings can be reclassified.
func RestoreLineChoices(ep Episode, lines []SourceLine, prev StructureDocument) bool {
	kinds := map[uuid.UUID]string{}
	for _, scene := range prev.Scenes {
		for _, v := range scene.Items {
			k := string(v.Kind)
			if v.Type == StructureItemTypeAction {
				k = "action"
			}
			kinds[v.Key] = k
		}
	}
	choices := make([]LineChoice, len(lines))
	for i, line := range lines {
		typ := kinds[line.Key]
		if typ == "" {
			typ = "heading"
		}
		choices[i] = LineChoice{Key: line.Key, Type: typ}
	}
	next, err := ClassifyEpisode(ep, lines, choices)
	if err != nil {
		return false
	}
	a, _ := json.Marshal(next)
	b, _ := json.Marshal(prev)
	if string(a) != string(b) {
		return false
	}
	for i, c := range choices {
		lines[i].Suggested = c.Type
	}
	return true
}
