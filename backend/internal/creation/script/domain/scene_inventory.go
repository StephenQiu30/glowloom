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
	Key                uuid.UUID       `json:"key"`
	Text               string          `json:"text"`
	Start              int             `json:"start"`
	End                int             `json:"end"`
	Suggested          string          `json:"suggested"`
	Speaker            string          `json:"speaker,omitempty"`
	SpeakerCandidateID *uuid.UUID      `json:"speaker_candidate_id,omitempty"`
	SpeakerBinding     *SpeakerBinding `json:"speaker_binding,omitempty"`
}

// LineChoice changes classification or speaker, never the source text or span.
type LineChoice struct {
	Key            uuid.UUID       `json:"key"`
	Type           string          `json:"type"`
	SpeakerBinding *SpeakerBinding `json:"speaker_binding,omitempty"`
	ClearSpeaker   bool            `json:"clear_speaker,omitempty"`
}

var sceneHeading = regexp.MustCompile(`^(第[〇零一二三四五六七八九十百两0-9]+场|(?:场景|内景|外景|内外景)[：: 0-9.、-]|(?i:INT\.|EXT\.|INT/EXT\.|I/E\.|INT\./EXT\.)|[0-9]+-[0-9]+[ .、])`)

// Layout is stripped only from the recognition view. Evidence always uses source spans.
var markupHeading = regexp.MustCompile(`^#{1,6}[ \t]+`)
var speakerLabel = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} .’'·_-]{0,39}(?:\s*[(（][^()（）]{1,24}[)）])?$`)

// Screen directions, display readouts and camera cues use the same colon as speech.
var screenDirection = regexp.MustCompile(`(?i)^(?:(?:QUICK |FAST )?(?:INTERCUT(?: WITH)?|FLASHBACK)|(?:MATCH |SMASH )?CUT TO|CLOSE (?:ON|UP)(?: [^:：]+)?|(?:DEEP )?(?:INSIDE|OUTSIDE|ON) [^:：]+|(?:FOOTAGE|VIDEO) ON [^:：]+|[^:：]+ POV|SLOW[- ]MOTION|SEQUENCE #?[0-9]+|BALANCE|[^:：]+ (?:RESTORATION|FAILURE IN))(?:$|[:：])`)
var direction = regexp.MustCompile(`(?i)^(?:片头|时间|地点|镜头|动作|字幕|转场|音效|人物|角色|道具|VFX SHOT|SFX SHOT|INSERT SHOT|CARD|TITLE|SUPER|CAPTION|CUT TO|FADE IN|FADE OUT|SFX|MUSIC|TRANSITION|NOTE|TIME|LOCATION|PROPS|CHARACTERS)(?:$|[:：])`)

func displayLine(line string) string {
	line = markupHeading.ReplaceAllString(strings.TrimSpace(line), "")
	for _, mark := range []string{"**", "__", "*", "_"} {
		if len(line) > 2*len(mark) && strings.HasPrefix(line, mark) && strings.HasSuffix(line, mark) {
			return strings.TrimSpace(line[len(mark) : len(line)-len(mark)])
		}
	}
	return line
}

func isDirection(v string) bool {
	return direction.MatchString(v) || screenDirection.MatchString(v) || isFlashbackMarker(v)
}

// A standalone time card can be formatted exactly like a character cue.
// Keep the original token separate from the action that follows it.
var timeCard = regexp.MustCompile(`(?i)^(?:later|(?:(?:a|an|one|two|three|a few|several|[0-9]+) )?(?:moment|second|minute|hour|day|week|month|year)s? later|稍后|片刻后|几分钟后)$`)

func isFlashbackMarker(v string) bool {
	return beginFlashback.MatchString(v) || endFlashback.MatchString(v)
}

// HasJoinedTimeCard detects cached analyses written before time cards were
// separated. Existing human structures still need their original line keys.
func HasJoinedTimeCard(lines []SourceLine) bool {
	for _, line := range lines {
		if first, _, ok := strings.Cut(line.Text, "\n"); ok {
			card := displayLine(first)
			if timeCard.MatchString(card) || isFlashbackMarker(card) {
				return true
			}
		}
	}
	return false
}

func standaloneCue(raw string) bool {
	v := displayLine(raw)
	if !speakerLabel.MatchString(v) || isDirection(v) || sceneHeading.MatchString(v) || IsEpisodeHeading(raw) || strings.HasSuffix(v, ".") || markupHeading.MatchString(raw) {
		return false
	}
	return raw != v || (strings.ToUpper(v) == v && strings.ToLower(v) != v)
}

func suggestLine(value string) string {
	if isDirection(displayLine(value)) {
		return "action"
	}
	if sceneHeading.MatchString(displayLine(value)) {
		return "heading"
	}
	prefix, _, ok := splitSpeech(value)
	if !ok || !speakerLabel.MatchString(prefix) || len(strings.Fields(prefix)) > 5 {
		return "action"
	}
	switch {
	case strings.Contains(prefix, "内心") || strings.Contains(strings.ToUpper(prefix), "（OS）"):
		return "inner"
	case strings.Contains(strings.ToUpper(prefix), "(V.O.)") || strings.Contains(strings.ToUpper(prefix), "(O.S.)") || strings.Contains(strings.ToUpper(prefix), "(ON TERMINAL)") || strings.Contains(prefix, "旁白") || strings.Contains(prefix, "画外") || strings.Contains(prefix, "电话"):
		return "voiceover"
	default:
		return "dialogue"
	}
}

func splitSpeech(value string) (string, string, bool) {
	if cue, body, ok := strings.Cut(value, "\n"); ok && standaloneCue(cue) {
		return displayLine(cue), strings.TrimSpace(body), strings.TrimSpace(body) != ""
	}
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
	runes := []rune(body)
	offset := ep.Start
	for raw := range strings.SplitAfterSeq(body, "\n") {
		value := strings.TrimSpace(raw)
		if value != "" {
			start := offset + utf8.RuneCountInString(raw) - utf8.RuneCountInString(strings.TrimLeftFunc(raw, unicode.IsSpace))
			key := uuid.NewSHA1(ep.ID, []byte("source/"+strconv.Itoa(start)))
			if n := len(lines); n > 0 && standaloneCue(lines[n-1].Text) && !timeCard.MatchString(displayLine(lines[n-1].Text)) && !standaloneCue(value) && !sceneHeading.MatchString(displayLine(value)) && !IsEpisodeHeading(value) && !isDirection(displayLine(value)) && !strings.Contains(lines[n-1].Text, "\n") && start-lines[n-1].End <= 8 {
				prev := &lines[n-1]
				prev.End = start + utf8.RuneCountInString(value)
				prev.Text = string(runes[prev.Start-ep.Start : prev.End-ep.Start])
				prev.Suggested = suggestLine(prev.Text)
			} else {
				lines = append(lines, SourceLine{Key: key, Text: value, Start: start, End: start + utf8.RuneCountInString(value), Suggested: suggestLine(value)})
			}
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
	if len(lines) > 0 && IsEpisodeHeading(lines[0].Text) {
		if len(choices) == 0 || choices[0].Key != lines[0].Key || choices[0].Type != "action" || choices[0].SpeakerBinding != nil || choices[0].ClearSpeaker {
			return StructureDocument{}, ErrInvalidStructure
		}
		lines, choices = lines[1:], choices[1:]
	}
	return classifyLines(ep, lines, choices)
}

func classifyLines(ep Episode, lines []SourceLine, choices []LineChoice) (StructureDocument, error) {
	var doc StructureDocument
	if len(lines) != len(choices) || len(lines) == 0 {
		return doc, ErrInvalidStructure
	}
	for i, v := range lines {
		if v.Key != choices[i].Key {
			return StructureDocument{}, ErrInvalidStructure
		}
		binding, err := choices[i].speaker(v.SpeakerBinding)
		if err != nil {
			return StructureDocument{}, err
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
			if binding != nil {
				pinned := *binding
				line.CharacterID = &pinned.CharacterID
				line.CharacterVersionID = &pinned.VersionID
			}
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
	saved := map[uuid.UUID]LineChoice{}
	for _, scene := range prev.Scenes {
		for _, v := range scene.Items {
			k := string(v.Kind)
			if v.Type == StructureItemTypeAction {
				k = "action"
			}
			choice := LineChoice{Key: v.Key, Type: k}
			if v.CharacterID != nil && v.CharacterVersionID != nil {
				choice.SpeakerBinding = &SpeakerBinding{CharacterID: *v.CharacterID, VersionID: *v.CharacterVersionID}
			}
			saved[v.Key] = choice
		}
	}
	choices := make([]LineChoice, len(lines))
	for i, line := range lines {
		choice, ok := saved[line.Key]
		if !ok {
			choice = LineChoice{Key: line.Key, Type: "heading"}
		}
		choices[i] = choice
	}
	// Reconstruct legacy documents with their original title item before
	// dropping that metadata from the next preview. Hand edits still conflict.
	if len(lines) > 0 && IsEpisodeHeading(lines[0].Text) && saved[lines[0].Key].Type == "" {
		lines, choices = lines[1:], choices[1:]
	}
	next, err := classifyLines(ep, lines, choices)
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
		lines[i].SpeakerBinding = c.SpeakerBinding
	}
	return true
}
