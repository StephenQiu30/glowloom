package domain

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// AssetCue is a suggestion grounded in the frozen excerpt. It is neither a
// confirmed asset nor a decision about who appears in any particular shot.
type AssetCue struct {
	Kind  string `json:"kind"`
	Basis string `json:"basis"`
	Name  string `json:"name"`
	Quote string `json:"quote"`
}

var (
	placePrefix    = regexp.MustCompile(`^(?i:INT\.?/EXT\.|I/E\.|INT\.|EXT\.|内外景|内景|外景|第[〇零一二三四五六七八九十百两0-9]+场|场景\s*[0-9]+)[：:\s.、-]+(?:内景\s+|外景\s+)?`)
	placeTime      = regexp.MustCompile(`(?i)(?:\s+-\s+|\s*[–—·]\s*|\s+)(?:DAY|NIGHT|DAWN|DUSK|EVENING|MORNING|AFTERNOON|日|夜|白天|夜晚|傍晚|深夜|清晨|黄昏|黎明)$`)
	placeSeparator = regexp.MustCompile(`\s+[/／]\s+`)
	nonActor       = regexp.MustCompile(`(?i)^(?:TERMINAL|AUTOMATED VOICE|COMPUTER|SYSTEM|NARRATOR|MOMENTS LATER|LATER|CONTINUED|END|旁白|画外音|音效|系统|终端|字幕|转场|片尾|稍后)$`)
	// Limit inferred ownership to a single subject acting on a personal
	// object. A pronoun alone or an interaction with someone else is ambiguous.
	possessiveObject = regexp.MustCompile(`\b([A-Z][a-zA-Z'-]+(?: [A-Z][a-zA-Z'-]+)?)['’][sS]\s+(` + personalObject + `)\b`)
	subjectObject    = regexp.MustCompile(`\b([A-Z][a-zA-Z'-]+(?: [A-Z][a-zA-Z'-]+)?)\s+(?i:raises|holds|checks|lifts|taps|grabs|opens|clutches|retrieves|uses|pulls out|looks (?:down )?at|stares (?:blankly )?at|speaks? into|dials on|glances at)\s+(?i:his|her|their)\s+(?i:own\s+)?(` + personalObject + `)\b`)
	nonOwner         = regexp.MustCompile(`(?i)^(?:he|she|it|they|we|you|this|that|someone|everyone|nobody|a|an|the|her|his|their|its|my|your|our|who|what|mom|dad|father|mother|uncle|aunt|one|at|on|in|to|for|with|and|but|then|suddenly|meanwhile)(?: |$)`)
)

const personalObject = `(?i:(?:(?:smart|mobile|cell|wrist|positioning|holographic|digital|gold|silver|pocket|wedding|engagement|ID|key)\s+){0,2}(?:phone|smartphone|terminal|wristband|watch|bracelet|necklace|pendant|ring|wallet|handbag|passport|badge|keys?|keycard|laptop|tablet|camera|earpiece|radio|device))`

func headedAssetLines(body string) []SourceLine {
	count := utf8.RuneCountInString(body)
	if count == 0 || count > 8000 {
		return nil
	}
	lines, err := AnalyzeEpisodeBody(Episode{End: count}, body)
	if err != nil || !IsEpisodeHeading(lines[0].Text) {
		return nil
	}
	for _, line := range lines[1:] {
		if IsEpisodeHeading(line.Text) {
			return nil
		}
	}
	return lines[1:]
}

func speakingName(line string) (string, string) {
	cue, _, ok := splitSpeech(line)
	if !ok {
		return "", ""
	}
	name, _, _ := strings.Cut(cue, "(")
	name, _, _ = strings.Cut(name, "（")
	name = strings.TrimSpace(name)
	if nonActor.MatchString(name) || isDirection(name) {
		return "", ""
	}
	return name, cue
}

func headingPlaces(raw string) []string {
	value := displayLine(raw)
	if !placePrefix.MatchString(value) {
		return nil
	}
	value = placeTime.ReplaceAllString(placePrefix.ReplaceAllString(value, ""), "")
	return placeSeparator.Split(value, -1)
}

// ScreenplayAssetCues only handles one headed episode. Partial selections
// continue to use the explicit selection workflow without supplementation.
func ScreenplayAssetCues(body string) []AssetCue {
	var cues []AssetCue
	seen := map[string]int{}
	add := func(kind, basis, name, quote string) {
		name = strings.TrimSpace(name)
		if name == "" || utf8.RuneCountInString(name) > 100 || utf8.RuneCountInString(quote) > 256 || strings.ContainsAny(name+quote, "\x00\r\n") {
			return
		}
		key := kind + "/" + strings.ToLower(strings.ReplaceAll(name, "’", "'"))
		cue := AssetCue{Kind: kind, Basis: basis, Name: name, Quote: quote}
		if i, ok := seen[key]; ok {
			if cues[i].Basis == "voice" && basis == "speech" {
				cues[i] = cue
			}
			return
		}
		if len(cues) >= 100 {
			return
		}
		seen[key] = len(cues)
		cues = append(cues, cue)
	}
	for _, line := range headedAssetLines(body) {
		switch line.Suggested {
		case "heading":
			for _, place := range headingPlaces(line.Text) {
				add("scene", "heading", place, line.Text)
			}
		case "dialogue", "voiceover", "inner":
			name, cue := speakingName(line.Text)
			if name == "" {
				continue
			}
			basis := "speech"
			if line.Suggested != "dialogue" {
				basis = "voice"
			}
			add("character", basis, name, cue)
		case "action":
			if isDirection(displayLine(line.Text)) {
				continue
			}
			for _, pattern := range []*regexp.Regexp{possessiveObject, subjectObject} {
				for _, m := range pattern.FindAllStringSubmatch(line.Text, -1) {
					if nonOwner.MatchString(m[1]) {
						continue
					}
					name := m[0]
					if pattern == subjectObject {
						name = m[1] + "'s " + m[2]
					}
					add("prop", "owner", name, m[0])
				}
			}
		}
	}
	return cues
}
