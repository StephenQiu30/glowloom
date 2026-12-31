package domain

import (
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

// LookCue retains the original wording and the episode where the wardrobe
// evidence occurred. No scene, reference image or facial detail is inferred.
type LookCue struct {
	EpisodeID   uuid.UUID
	Name, Quote string
}

var (
	actorIntroduction = regexp.MustCompile(`\b([A-Z][A-Z'-]+ [A-Z][A-Z'-]+)\s*\(\d{1,2}s?\b|\b\d{1,2}[- ]year[- ]old(?: [a-z]+,?)? ([A-Z][A-Z'-]+ [A-Z][A-Z'-]+)\b`)
	hanActor          = regexp.MustCompile(`^[\p{Han}·]{2,12}$`)
	hanLook           = regexp.MustCompile(`^(?:[，,]\s*)?(?:身穿|穿着|换上|身着|披着|戴着)([\p{Han}]{0,10}?(?:大衣|风衣|衬衫|外套|羽绒服|防护服|病号服|毛衣|墨镜|眼镜|西装|长袍|浴袍|礼服|制服|校服|长裙|连衣裙|短裙|裙|帽子|围巾))`)
	negativeWardrobe  = regexp.MustCompile(`(?i)\b(?:no|not|never|without|isn't|wasn't|friend|brother|sister|mother|father|child|son|daughter|partner|man|woman|wears|holds|takes|buys|picks|sees|gives|hands|brought|lost|stole|sold|wearing|carrying)\b`)
)

const (
	actorAside  = `(?:\s*\([^()]{1,240}\))?`
	dressing    = `(?:(?:now|also|still|is|was|seen|both|immaculately)\s+)*(?:wears|wearing|dressed in|clad in|slips into|changes into|putting on|puts on|steps out of (?:the |a )?[\w-]+ in)`
	determiner  = `(?:(?:a pair of|her|his|their|the|a|an)\s+)?`
	clothes     = `(?:[a-z-]+(?:,? +)){0,4}?(?:[\w-]*suit|jacket|uniform|coat|blouse|shirt|dress|gown|bathrobe|apron|blazer|hoodie|robe|tuxedo|haute couture|[\w-]*hose|hat|sunglasses|glasses|heels|boots|scarf|dress shoes|sweater|mask|armor)\b`
	accessory   = `(?:belt|watch|tie|shoes|gloves|heels|boots|hat|bracelet|necklace|earrings|scarf|mask|bag)`
	accessories = `(?: on)?(?:(?:, | and |\. )(?:[a-z-]+ ){0,3}` + accessory + `){0,3}`
)

// Capture the wardrobe phrase only when it is grammatically attached to the
// named subject. Short descriptions and close-ups may contain lowercase
// asides, but must stop at a new name, clause, or sentence.
var wardrobePatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)^` + actorAside + `(?:,\s*|\s+)` + dressing + `\s+` + determiner + `(` + clothes + accessories + `)`),
	regexp.MustCompile(`(?i)^['’]s (` + clothes + `)`),
	regexp.MustCompile(`^` + actorAside + `,\s*(?:[a-z0-9 -]{1,44}(?:, | and )){0,2}(dressed (?:simply|casually|formally|elegantly)|(?:sunglasses|glasses|hat|boots|coat|mask) on` + accessories + `)`),
	regexp.MustCompile(`^` + actorAside + ` (?:stands|poses|sits) [a-z0-9, -]{1,120}\. CLOSE ON:\s+((?i:` + clothes + accessories + `))`),
}

func wardrobePhrase(tail string, han bool) (string, int) {
	if han {
		if pos := hanLook.FindStringSubmatchIndex(tail); pos != nil {
			return tail[pos[2]:pos[3]], pos[1]
		}
		return "", 0
	}
	for _, pattern := range wardrobePatterns {
		if pos := pattern.FindStringSubmatchIndex(tail); pos != nil {
			label := tail[pos[2]:pos[3]]
			if !negativeWardrobe.MatchString(label) && !strings.Contains(strings.ToLower(tail[:pos[2]]), " not ") {
				return label, pos[1]
			}
		}
	}
	return "", 0
}

// Only an unambiguous introduction can license a first-name alias.
func actorForms(body, name string) []string {
	name = strings.Join(strings.Fields(name), " ")
	if hanActor.MatchString(name) {
		return []string{name}
	}
	parts := strings.Fields(name)
	if len(parts) < 1 || len(parts) > 3 || utf8.RuneCountInString(name) > 100 {
		return nil
	}
	for _, p := range parts {
		if !isLatinName(p) {
			return nil
		}
	}
	forms := []string{name}
	introductions := map[string]bool{}
	for _, m := range actorIntroduction.FindAllStringSubmatch(body, -1) {
		full := m[1] + m[2]
		if strings.EqualFold(strings.Fields(full)[0], parts[0]) {
			introductions[subjectKey(full)] = true
		}
	}
	if len(parts) == 1 && len(introductions) > 1 {
		return nil
	}
	if len(introductions) == 1 {
		if len(parts) == 1 {
			for full := range introductions {
				forms = append([]string{full}, forms...)
			}
		} else if introductions[subjectKey(name)] {
			forms = append(forms, parts[0])
		}
	}
	return forms
}

func lookSubject(body, name string) *regexp.Regexp {
	forms := actorForms(body, name)
	if len(forms) == 0 {
		return nil
	}
	if hanActor.MatchString(forms[0]) {
		return regexp.MustCompile(`(?:^|[，。；：、\s])` + regexp.QuoteMeta(forms[0]))
	}
	for i, form := range forms {
		forms[i] = regexp.QuoteMeta(form)
	}
	return regexp.MustCompile(`(?i)\b(?:` + strings.Join(forms, "|") + `)\b`)
}

// ScreenplayLookCues finds wardrobe evidence for one character in the supplied episode spans.
func ScreenplayLookCues(body string, episodes []Episode, name string) ([]LookCue, error) {
	subject := lookSubject(body, name)
	if subject == nil {
		return nil, nil
	}
	han := hanActor.MatchString(name)
	runes := []rune(body)
	var result []LookCue
	previous := 0
	for _, ep := range episodes {
		if ep.Start < previous || ep.Start >= ep.End || ep.End > len(runes) || ep.ID == uuid.Nil || ep.IsDelete {
			return nil, ErrInvalidSpan
		}
		previous = ep.End
		text := string(runes[ep.Start:ep.End])
		if !subject.MatchString(text) {
			continue
		}
		lines, err := AnalyzeEpisodeBody(ep, text)
		if err != nil {
			return nil, err
		}
		seen := map[string]bool{}
		for _, line := range lines {
			if line.Suggested != "action" || IsEpisodeHeading(line.Text) {
				continue
			}
			for _, at := range subject.FindAllStringIndex(line.Text, -1) {
				tail := line.Text[at[1]:]
				label, end := wardrobePhrase(tail, han)
				if end == 0 {
					continue
				}
				quote := strings.TrimSpace(line.Text[at[0] : at[1]+end])
				if seen[subjectKey(label)] || utf8.RuneCountInString(quote) > 320 || utf8.RuneCountInString(label) > 100 {
					continue
				}
				seen[subjectKey(label)] = true
				result = append(result, LookCue{EpisodeID: ep.ID, Name: label, Quote: quote})
			}
		}
	}
	return result, nil
}
