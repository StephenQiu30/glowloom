package domain

import (
	"regexp"
	"slices"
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
	// A capitalized full name by itself is not evidence of an appearance.
	actionName     = regexp.MustCompile(`^[A-Z][A-Z'-]+(?: [A-Z][A-Z'-]+){1,2}\b`)
	placePrefix    = regexp.MustCompile(`^(?i:INT\.?/EXT\.|I/E\.|INT\.|EXT\.|内外景|内景|外景|第[〇零一二三四五六七八九十百两0-9]+场|场景\s*[0-9]+)[：:\s.、-]+(?:内景\s+|外景\s+)?`)
	placeTime      = regexp.MustCompile(`(?i)(?:\s+-\s+|\s*[–—·]\s*|\s+)(?:DAY|NIGHT|DAWN|DUSK|EVENING|MORNING|AFTERNOON|日|夜|白天|夜晚|傍晚|深夜|清晨|黄昏|黎明)$`)
	placeSeparator = regexp.MustCompile(`\s+[/／]\s+`)
	nonActor       = regexp.MustCompile(`(?i)^(?:TERMINAL|AUTOMATED VOICE|COMPUTER|SYSTEM|NARRATOR|MOMENTS LATER|LATER|CONTINUED|END|旁白|画外音|音效|系统|终端|字幕|转场|片尾|稍后)$`)
	// Limit inferred ownership to a single subject acting on a personal
	// object. A pronoun alone or an interaction with someone else is ambiguous.
	possessiveObject = regexp.MustCompile(`\b([A-Z][a-zA-Z'-]+(?: [A-Z][a-zA-Z'-]+)?)['’][sS]\s+(` + personalObject + `)\b`)
	subjectObject    = regexp.MustCompile(`\b([A-Z][a-zA-Z'-]+(?: [A-Z][a-zA-Z'-]+)?)\s+(?i:raises|holds|checks|lifts|taps|grabs|opens|clutches|retrieves|uses|pulls out|looks (?:down )?at|stares (?:blankly )?at|speaks? into|dials on|glances at)\s+(?i:his|her|their)\s+(?i:own\s+)?(?i:(?:dead|buzzing|broken|flashing)\s+)?(` + personalObject + `)\b`)
	nonOwner         = regexp.MustCompile(`(?i)^(?:he|she|it|they|we|you|this|that|someone|everyone|nobody|a|an|the|her|his|their|its|my|your|our|who|what|mom|dad|father|mother|uncle|aunt|one|at|on|in|to|for|with|and|but|then|suddenly|meanwhile)(?: |$)`)
)

const personalObject = `(?i:(?:(?:smart|mobile|cell|wrist|positioning|holographic|digital|gold|silver|pocket|wedding|engagement|ID|key)\s+){0,2}(?:phone|smartphone|terminal|wristband|watch|bracelet|necklace|pendant|ring|wallet|handbag|passport|badge|keys?|keycard|laptop|tablet|camera|earpiece|radio|device))`

// A parenthetical device direction describes the speaker's action. Quoted
// dialogue after the parenthesis must never become part of its proof.
const communicationDevice = `(?i:(?:(?:smart|mobile|cell|wrist|positioning|holographic|digital)\s+){0,2}(?:phone|smartphone|terminal|wristband|watch|earpiece|radio|device))`

var deviceAside = regexp.MustCompile(`^\((?i:talking|speaking|whispering|yelling|screaming|shouting) into (([A-Z][a-zA-Z'-]+(?: [A-Z][a-zA-Z'-]+)?)['’][sS] ` + communicationDevice + `)\)`)

func directedDevice(words string) (direction, label string) {
	if m := deviceAside.FindStringSubmatch(words); m != nil && !nonOwner.MatchString(m[2]) {
		return m[0], m[1]
	}
	return "", ""
}

var (
	cameraClose = regexp.MustCompile(`(?i)^close (?:on|up)(?:[:：]\s*|\s+)`)
	cameraPOV   = regexp.MustCompile(`(?i)^(?:from )?[a-z'-]+(?: [a-z'-]+)?['’]s (?:(?:hazy|blurry|blurred) )?pov[:：]\s*`)
)

// Strip only a supported camera prefix. Do not promote the viewer to the
// owner of an item, or treat a caption, vision or sound cue as an action.
func physicalDirection(line string) string {
	if !isDirection(line) {
		return line
	}
	if prefix := cameraClose.FindString(line); prefix != "" {
		return line[len(prefix):]
	}
	if prefix := cameraPOV.FindString(line); prefix != "" {
		return line[len(prefix):]
	}
	return ""
}

const toyModel = `(?:[a-z]+-)?(?:car|train|plane|truck|boat|robot|rocket|bus|ship)`

// Keep an unnamed communication device as an object for review. A recipient
// named after "dialing" and a pronoun before a screen do not identify its owner.
const callDevice = `(?i:(?:(?:smart|mobile|cell|wrist|holographic|positioning) ){0,2}(?:phone|smartphone|terminal|wristband))`

// An "ON ... SCREEN:" direction identifies the display only. Its
// contents must not introduce people or additional props.
var deviceScreen = regexp.MustCompile(`(?i)((?:^|[.!?;]\s+)on (?:his|her|their) (` + callDevice + `) screen)(?:[,:：—][^.!?;]*|$)`)

func unquotedAction(action string) string {
	unquoted := quotedSpeech.ReplaceAllString(action, " ")
	return deviceScreen.ReplaceAllString(unquoted, "$1")
}

// A visible action can establish a prop without establishing ownership.
var (
	handledToy    = regexp.MustCompile(`(?i)\b(?:plays with|playing with|rolls|rolling|clutches|clutching|holds|holding) (?:his|her|their|the|an?) ((?:toy (?:` + toyModel + `|doll)|` + toyModel + ` toy))(?:[,.!]|$| (?:back and forth|around|across|along|down|on|in|while|and)\b)`)
	actionSubject = regexp.MustCompile(`^[A-Z][a-zA-Z'-]+(?: [A-Z][a-zA-Z'-]+)?\b`)
	removedItems  = regexp.MustCompile(`(?i)\b(?:takes|pulls|draws|retrieves|removes|extracts)(?: out)? (?:a few |a handful of |some |an? )?((?:(?:credit|silver|gold|paper|bank|casino|poker) )?(?:chips?|coins?|bills?|notes?|cash|tokens?|cards?)) (?:from|out of) (?:his|her|their|the|a) (wallet|purse|handbag|pocketbook)(?:[,.!]|$| (?:and|before|while)\b)`)
)

// Keep the actual noun, without the user of an object or a claimed owner.
// Require the complete action and a noun boundary to exclude a cue case,
// a picture of the item, or two people merely standing beside it.
var visibleUse = []*regexp.Regexp{
	regexp.MustCompile(`\b(?i:(?:re)?dial(?:s|ing)|call(?:s|ing)) [A-Z][A-Za-z'-]+(?: [A-Z][A-Za-z'-]+)? (?i:(?:on|using|with) (?:his|her|their)) (` + callDevice + `)(?:[.,!]|$)`),
	regexp.MustCompile(`(?i)\b(?:flashes|appears|pops up|shows up|blinks|scrolls) on (?:his|her|their) (` + callDevice + `) screen(?:[.,!:—]|$)`),
	regexp.MustCompile(`(?i)\b(?:a|the) ((?:billiard|pool|cue) (?:stick|cue)) (?:strikes|hits|rolls|falls|breaks)\b`),
	regexp.MustCompile(`(?i)\b(?:drying|dries|wipes|wiping) (?:them|it|(?:(?:her|his|their|the) )?(?:hands|face|hair|legs)) with (?:a|the) ((?:[a-z-]+ )?towel)(?:[.,!]|$)`),
	regexp.MustCompile(`(?i)\b(?:swirling|swirls|sips|sipping) (?:a|his|her|their|the) ((?:[a-z-]+ )?(?:drink|cocktail))(?:[.,!]|$)`),
}

var directItem = regexp.MustCompile(`(?:^|[.!]\s+)([A-Z][a-zA-Z'-]+(?: [A-Z][a-zA-Z'-]+)?) (?i:(?:steps|climbs|gets) out of (?:her|his|their) ((?:[a-z-]+ ){0,3}(?:car|vehicle|truck|cab|boat|van|ship))|drops (?:her|his|their) ((?:billiard|pool|cue) (?:stick|cue)))(?:[.,!]|$| (?:with|and|while|at|in|on|to)\b)`)

// Keep the named subject and the complete device in a single action.
// The subject of a recording operates the device. The recording itself,
// a bystander or a previous device handed to somebody is not the target.
const namedAction = `^(([A-Z][a-zA-Z'-]+(?: [A-Z][a-zA-Z'-]+)?)(?: \([0-9]{1,2}s?(?:, [a-z -]{1,64})?\))? `

var heldDevice = regexp.MustCompile(namedAction +
	`(?i:(?:(?:rushes|steps|walks|runs) (?:forward|over|up) and )?(?:quickly |hurriedly )?(?:retrieves|takes out|pulls out) (?:his|her|their) own |thrusts (?:his|her|their) (?:own )?)` +
	`(` + personalObject + `))(?i:[.!]|$| (?:in|at|towards?|forward|from|out of)\b)`)

var recordingDevice = regexp.MustCompile(namedAction +
	`(?i:(?:(?:starts|begins|continues) (?:recording(?: (?:video|audio))?|filming)|records (?:video|audio)|films) (?:on|with|using) (?:his|her|their) (?:own )?)` +
	`((?i:(?:(?:smart|mobile|cell|wrist|digital|holographic) ){0,2}(?:phone|smartphone|terminal|camera|tablet|recorder))))(?i:[.,!]|$| (?:and|while|as|in|at|from)\b)`)

// A tap can be followed by a handoff. Only the device that was
// actually touched belongs to this action. A bare pad may be paper.
var touchedDevice = regexp.MustCompile(namedAction +
	`(?i:(?:(?:taps|swipes) on|presses (his|her|their) (?:thumb|finger|index finger) (?:to|against|on) the (?:biometric (?:sensor|seal)|fingerprint (?:reader|scanner)|touchscreen) on) (his|her|their) (?:own )?)` +
	`((?i:(?:(?:smart|mobile|cell|wrist|digital|holographic) ){0,2}(?:phone|smartphone|terminal|tablet)|(?:digital|holographic|touch) pad)))(?i:[.!]|$| (?:and|while)\b)`)

type deviceAction struct {
	actor, object, relation, quote string
}

func namedDeviceAction(text string) (deviceAction, bool) {
	if m := touchedDevice.FindStringSubmatch(text); m != nil && !nonOwner.MatchString(m[2]) {
		// A named actor pressing her thumb on his phone does not establish ownership.
		if m[3] == "" || strings.EqualFold(m[3], m[4]) {
			return deviceAction{actor: m[2], object: m[5], relation: "uses", quote: m[1]}, true
		}
	}
	for _, action := range []struct {
		match    *regexp.Regexp
		relation string
	}{{heldDevice, "holds"}, {recordingDevice, "uses"}} {
		if m := action.match.FindStringSubmatch(text); m != nil && !nonOwner.MatchString(m[2]) {
			return deviceAction{actor: m[2], object: m[3], relation: action.relation, quote: m[1]}, true
		}
	}
	return deviceAction{}, false
}

func namedDevices(line string) []deviceAction {
	var found []deviceAction
	for _, sentence := range actionSentence.FindAllString(line, -1) {
		if d, ok := namedDeviceAction(strings.TrimSpace(sentence)); ok {
			found = append(found, d)
		}
	}
	return found
}

// A case or charger is a separate object. A matching noun prefix is not
// evidence that the person has the device itself.
var accessorySuffix = regexp.MustCompile(`(?i)^[\s-]+(?:case|cover|holder|charger|stand|strap|manual|box)\b`)

func handledObjects(line string, add func(kind, basis, name, quote string)) {
	for _, d := range namedDevices(line) {
		add("prop", "owner", d.actor+"'s "+d.object, d.quote)
	}
	for _, pattern := range visibleUse {
		for _, m := range pattern.FindAllStringSubmatch(line, -1) {
			if !indirectObject.MatchString(m[1]) {
				add("prop", "object", m[1], m[1])
			}
		}
	}
	for _, pos := range directItem.FindAllStringSubmatchIndex(line, -1) {
		actor := line[pos[2]:pos[3]]
		p := pos[4:]
		if p[0] < 0 {
			p = p[2:]
		}
		noun := line[p[0]:p[1]]
		if !nonOwner.MatchString(actor) && !indirectObject.MatchString(noun) {
			add("prop", "owner", actor+"'s "+noun, line[pos[2]:p[1]])
		}
	}
	for _, match := range removedItems.FindAllStringSubmatch(line, -1) {
		for _, noun := range match[1:] {
			add("prop", "object", noun, noun)
		}
	}
	for _, pos := range handledToy.FindAllStringSubmatchIndex(line, -1) {
		noun := line[pos[2]:pos[3]]
		start := strings.LastIndexAny(line[:pos[0]], ".!?;:") + 1
		quote := strings.TrimSpace(line[start:pos[3]])
		actor := actionSubject.FindString(quote)
		if actor != "" && !nonOwner.MatchString(actor) && singleActorUse(quote, evidenceKey(actor), evidenceKey(noun)) {
			add("prop", "owner", actor+"'s "+noun, quote)
		} else {
			add("prop", "object", noun, noun)
		}
	}
}

// A close-up or a checking gesture can establish an object even when
// naming its owner would require resolving a pronoun. Preserve modifiers
// to avoid merging visually distinct objects under a generic noun.
const visualAccessory = `(?:[a-z-]+ ){0,2}(?:gold|silver|diamond|pearl|wedding|engagement|digital|pocket|smart) (?:watch|bracelet|necklace|pendant|ring|earpiece)`

var (
	// The complete object must be the subject of a physical movement,
	// not the passenger, operator or a prop mentioned in a conversation.
	movingItem     = regexp.MustCompile(`(?i)(?:^|[.!]\s+)(?:(?:suddenly|just then|at that moment), )?(?:a|an|the) ((?:[a-z][a-z-]* ){1,3}(?:[a-z]+-)?(?:car|train|plane|truck|bus|freighter|transport|ship|vehicle|bike|boat|phone|tablet|camera|suitcase|bag|ball|watch|ring|toy)|(?:[a-z][a-z-]* ){0,2}(?:family|photo|picture) frame)(?: from the previous (?:episode|scene))? (?:hurtles|falls|rolls|drops|slides|slips|skids|screeches|charges|speeds|swerves|brakes|stops|crashes|roars|approaches|collides|lands|accelerates|flies)\b`)
	indirectObject = regexp.MustCompile(`(?i)\b(?:and|or|of|for|in|on|at|from|beside|behind|inside|under|near|with|by|carrying|holding|using|driving|riding|pushing|wearing|guarding|his|her|their|my|your|our|a|an|the)\b`)
	closeUp        = regexp.MustCompile(`(?i)(?:^|[.!]\s+)close (?:on|up)[:：]\s*`)
	visualItem     = regexp.MustCompile(`(?i)^(?:(?:an?|the) )?(` + visualAccessory + `)$`)
	checkedItem    = regexp.MustCompile(`(?i)\b(?:checks|to check|checking) (?:his|her|their) (` + visualAccessory + `)(?:[.,!]|$)`)
	uncertainItem  = regexp.MustCompile(`(?i)\b(?:no|not|never|without|if|unless|might|could|should|would|may|must|pretends?|pretending|wants?|wishes?|hopes?|plans?|imagines?|refuses?|tries|fails?|missing|lost|absent|instead|like)\b|["“”「」?]`)
)

var (
	actionSentence  = regexp.MustCompile(`[^.!?;。？！；]+[.!?;。？！；]?`)
	dependentAction = regexp.MustCompile(`(?i)(?:, as if | as (?:she|he|they) (?:tries|try) to )`)
	pictureFrame    = regexp.MustCompile(`(?i)\bpicture frame\b`)
	reportedItem    = regexp.MustCompile(`(?i)\b(?:claims?|reports?|mentions?|describes?|dreams?|hallucinations?|remembers?|recalls?|pictures?|tells?|says?|reads? about|thinks? of|a (?:photo|picture|drawing) of)\b|[？]`)
)

// Keep a sentence boundary in place of a discarded claim so later
// pronouns can never pick up an actor from before it.
func propActions(action string) string {
	unquoted := unquotedAction(action)
	return actionSentence.ReplaceAllStringFunc(unquoted, func(sentence string) string {
		if cut := dependentAction.FindStringIndex(sentence); cut != nil && !strings.HasSuffix(sentence, "?") {
			sentence = sentence[:cut[0]] + "."
		}
		if uncertainItem.MatchString(sentence) || reportedItem.MatchString(pictureFrame.ReplaceAllString(sentence, "frame")) {
			return ". "
		}
		return sentence
	})
}

func visualObject(action string) string {
	if uncertainItem.MatchString(action) {
		return ""
	}
	if pos := closeUp.FindStringIndex(action); pos != nil {
		phrases := strings.SplitN(action[pos[1]:], ".", 3)
		for _, phrase := range phrases[:min(2, len(phrases))] {
			if m := visualItem.FindStringSubmatch(strings.TrimSpace(phrase)); m != nil && !nonOwner.MatchString(m[1]) {
				return m[1]
			}
		}
	}
	if m := checkedItem.FindStringSubmatch(action); m != nil && !nonOwner.MatchString(m[1]) {
		for _, owner := range subjectObject.FindAllStringSubmatch(action, -1) {
			if !nonOwner.MatchString(owner[1]) && strings.EqualFold(m[1], owner[2]) {
				return ""
			}
		}
		return m[1]
	}
	return ""
}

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

// A named vehicle interior can be both a reusable setting and a physical
// prop. Keep the entire possessive phrase and require a complete place, not
// a partial match such as a car park or a showroom.
const vehicleType = `(?:car|truck|plane|boat|jet|bike|motorcycle|van|bus|shuttle|vehicle|taxi|helicopter|ship)`

var (
	interiorPrefix = regexp.MustCompile(`^(?i:INT\.?/EXT\.|I/E\.|INT\.)\s+`)
	ownedVehicle   = regexp.MustCompile(`^([A-Z][a-zA-Z-]+(?: [A-Z][a-zA-Z-]+)?)['’][sS] (?i:(?:[a-z-]+ ){0,2}` + vehicleType + `)$`)
	vehicleSuffix  = regexp.MustCompile(`(?:^| )` + vehicleType + `$`)
)

func vehicleOwner(raw, place string) string {
	if !interiorPrefix.MatchString(displayLine(raw)) {
		return ""
	}
	match := ownedVehicle.FindStringSubmatch(strings.TrimSpace(place))
	if match == nil || nonOwner.MatchString(match[1]) {
		return ""
	}
	return match[1]
}

// ScreenplayVehicleOwnerConflict prevents a generic prop from binding different
// named vehicles across episodes. Only complete interiors from this same book
// count. A single owner does not, by itself, prove the identity of the prop.
func ScreenplayVehicleOwnerConflict(book, name string) bool {
	key := evidenceKey(name)
	if !vehicleSuffix.MatchString(key) || strings.Contains(key, "'s ") {
		return false
	}
	if article, rest, ok := strings.Cut(key, " "); ok && (article == "the" || article == "a" || article == "an") {
		key = rest
	}
	var first string
	var aliases []string
	for raw := range strings.SplitSeq(book, "\n") {
		if !strings.ContainsAny(raw, "'’") {
			continue
		}
		for _, place := range headingPlaces(raw) {
			owner := vehicleOwner(raw, place)
			if owner == "" || !strings.HasSuffix(evidenceKey(place), " "+key) {
				continue
			}
			if first == "" {
				first = owner
				continue
			}
			if strings.EqualFold(first, owner) {
				continue
			}
			if aliases == nil {
				aliases = actorForms(book, first)
			}
			if !slices.ContainsFunc(aliases, func(alias string) bool { return strings.EqualFold(alias, owner) }) {
				return true
			}
		}
	}
	return false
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
				if vehicleOwner(line.Text, place) != "" {
					add("prop", "owner", strings.TrimSpace(place), strings.TrimSpace(place))
				}
			}
		case "dialogue", "voiceover", "inner":
			name, cue := speakingName(line.Text)
			if _, words, ok := splitSpeech(line.Text); ok && name != "" {
				if _, label := directedDevice(words); label != "" {
					add("prop", "owner", label, label)
				}
			}
			if name == "" {
				continue
			}
			basis := "speech"
			if line.Suggested != "dialogue" {
				basis = "voice"
			}
			add("character", basis, name, cue)
		case "action":
			visible := displayLine(line.Text)
			if name := visualObject(visible); name != "" {
				add("prop", "object", name, name)
			}
			if !direction.MatchString(visible) {
				for _, view := range deviceScreen.FindAllStringSubmatch(quotedSpeech.ReplaceAllString(visible, " "), -1) {
					add("prop", "object", view[2], view[2])
				}
			}
			visible = physicalDirection(visible)
			if visible == "" {
				continue
			}
			for _, sentence := range actionSentence.FindAllString(unquotedAction(visible), -1) {
				sentence = strings.TrimSpace(sentence)
				name := actionName.FindString(sentence)
				if name != "" && !nonOwner.MatchString(name) && !nonActor.MatchString(name) &&
					strings.Contains(visible, sentence) && actorOnStage(sentence, []string{name}) {
					add("character", "action", name, sentence)
				}
			}
			action := propActions(visible)
			handledObjects(action, add)
			for _, m := range movingItem.FindAllStringSubmatch(action, -1) {
				if !indirectObject.MatchString(m[1]) {
					add("prop", "object", m[1], m[1])
				}
			}
			for _, pattern := range []*regexp.Regexp{possessiveObject, subjectObject} {
				for _, pos := range pattern.FindAllStringSubmatchIndex(action, -1) {
					actor := action[pos[2]:pos[3]]
					if nonOwner.MatchString(actor) || accessorySuffix.MatchString(action[pos[1]:]) {
						continue
					}
					quote := action[pos[0]:pos[1]]
					name := quote
					if pattern == subjectObject {
						name = actor + "'s " + action[pos[4]:pos[5]]
					}
					add("prop", "owner", name, quote)
				}
			}
		}
	}
	return cues
}
