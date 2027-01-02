package domain

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

var (
	quotedSpeech = regexp.MustCompile(`“[^”]*”|"[^"]*"|「[^」]*」`)
	speechAside  = regexp.MustCompile(`^[（(][^()（）]{1,100}[)）]$`)
	// The subject must take an action. Bare lists of names, photo captions,
	// possessives and comments about someone else are not enough.
	actorAction = regexp.MustCompile(`(?i)^(?:\s*\([0-9]{1,2}s?\b[^()]*\)|` +
		`(?:,?\s+and [a-z'-]+(?: [a-z'-]+)?)?(?:,\s*|\s+)(?:now |still |both |[a-z]+ly )?` +
		`(?:(?:is|are) (?:trapped|standing|sitting|lying|carried|unconscious|walking)|` +
		`(?:lean|slam|walk|stand|step|run|enter|exit|kneel|jump|hug|smile|laugh|giggle|nod|turn|collapse|hold|raise|crawl|reach|stumble|sit|fall|climb|storm|grab|kiss|clutch|return|wait|come|arrive|rush|appear|look|follow|approach|wear|take|lie|open|push|pull|get|move|glance|check|stare|cross|press|adjust|tap|lift|hook|grip|flinch|wrap|roll|play|cling|dangle|catch|slip|freeze|grin|gasp|shout|beam|stop|watch|carry|writhe|sob|scowl|snatch|smirk|scream|fling|gaze|spring|stride|tremble|crouch|guide|crowd|struggle|scramble|search|flank)(?:s|es|ing)?)\b)`)
	hanAction    = regexp.MustCompile(`^(?:[，,]\s*)?(?:身穿|穿着|换上|身着|披着|戴着|走|跑|站|坐|看|拿|举|转|笑|哭|点头|伸|踢|打|开|抓|进|出|推|躺|起身|冲|跳|弯腰|抱|摇头|挥手|跌|摔)`)
	actionStart  = regexp.MustCompile(`(?i)(?:(?:^|[.!?,;:]\s+)(?:(?:then|as|with|while|meanwhile|suddenly|behind them|beside them|nearby|the) )?|(?:^|\s)and )$`)
	carriedActor = regexp.MustCompile(`(?i)\b(?:lifts?|carries|carrying|cradles?|embraces?|gathers?) (?:(?:a|an|the) )?(?:(?:unconscious|injured|sleeping|bleeding|[a-z]+-(?:faced|lipped|haired)) )?$`)
	carriedAlong = regexp.MustCompile(`(?i)\b(?:carries|carrying) (?:[a-z'-]+ ){1,5}in (?:his|her|their) arms, (?:and )?(?:[a-z]+-(?:faced|lipped|haired) )?$`)
	onBack       = regexp.MustCompile(`(?i)^ on (?:his|her|their) back\b`)
	carriedTail  = regexp.MustCompile(`(?i)^(?:$|[,.!?;]| (?:in|on|off|and|as|across|to|through|into|out|from|up|down|while|with|past|towards?)\b)`)
	hanStart     = regexp.MustCompile(`(?:^|[，。；：、\s])$`)
	// A bare pronoun is not a reusable project identity. Keep that card
	// available for review, even when the words occur in an action line.
	unboundProp  = regexp.MustCompile(`(?i)^(?:a |an |the )?(?:his|her|their|our|your|my|its)\s+`)
	settingIntro = regexp.MustCompile(`^(?:amidst|amid|in|during|under|through|against) the (?:[a-z-]+ ){0,4}(?:[a-z-]+|[a-z-]+'s (?:[a-z-]+ ){0,2}(?:car|van|truck|vehicle|boat)),\s+`)
	ownerUse     = regexp.MustCompile(`(?i)^(?:raises|holds|checks|lifts|taps|grabs|drops|(?:steps|climbs|gets) out of|opens|clutches|retrieves|uses|pulls out|looks (?:down )?at|stares (?:blankly )?at|(?:struggles to )?speaks? into|dials on|glances at|crawls (?:through [a-z ]{1,20} )?toward)\s+(?:(?:the )?(?:dead )?screen of )?(?:his|her|their) (?:own )?(?:(?:dead|buzzing|broken|flashing|personal|holographic) )?$`)
)

// ScreenplayAssetEvidence returns a verbatim quotation for one candidate,
// never model prose. Only explicit introductions in the same frozen book
// license a short name. All other evidence must come from this episode.
func ScreenplayAssetEvidence(book, body, kind, name string) string {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 100 || strings.ContainsAny(name, "\r\n\x00") {
		return ""
	}
	lines := headedAssetLines(body)
	if len(lines) == 0 {
		return ""
	}
	var forms []string
	var owner, object string
	switch kind {
	case "character":
		if nonActor.MatchString(name) || isDirection(name) || unboundProp.MatchString(name) {
			return ""
		}
		forms = actorForms(book, name)
		// An exact short cue is still ambiguous when two people share it.
		// Numbered extras and other literal speaker labels remain eligible.
		if len(forms) == 0 && isLatinName(name) {
			return ""
		}
	case "prop":
		object = evidenceKey(name)
		if unboundProp.MatchString(object) || conflictsWithCastOrSet(book, object, lines) {
			return ""
		}
		if left, right, ok := strings.Cut(object, "'s "); ok {
			if left == "" || strings.Contains(right, "'s ") {
				return ""
			}
			owner, object = left, right
		} else if left, right, ok := strings.Cut(object, " of "); ok {
			owner, object = right, left
		}
		if owner != "" {
			forms = actorForms(book, owner)
			// A literal heading identifies the set even if the abbreviated
			// owner is ambiguous. It cannot also establish the prop.
			if len(forms) == 0 && isLatinName(owner) {
				return ""
			}
		}
	}
	var speech string
	skip := false
	for _, line := range lines {
		raw := line.Text
		visible := displayLine(raw)
		continuation := skip
		skip = speechAside.MatchString(visible)
		if utf8.RuneCountInString(raw) > 512 {
			continue
		}
		switch line.Suggested {
		case "heading":
			if kind == "location" || kind == "scene" || kind == "prop" {
				for _, place := range headingPlaces(raw) {
					if kind == "prop" && vehicleOwner(raw, place) == "" {
						continue
					}
					if key := evidenceKey(place); key != "" && key == evidenceKey(name) {
						return visible
					}
				}
			}
		case "dialogue", "voiceover", "inner":
			if _, words, ok := splitSpeech(raw); ok {
				skip = speechAside.MatchString(words)
				if kind == "prop" && owner != "" {
					if aside, label := directedDevice(words); label != "" && propOnStage(label, object, owner, forms) {
						if speaker, _ := speakingName(raw); speaker != "" {
							return aside
						}
					}
				}
			}
			if kind == "character" {
				speaker, cue := speakingName(raw)
				if strings.EqualFold(speaker, name) && speaker != "" {
					speech = cue
				}
				for _, f := range forms {
					if strings.EqualFold(speaker, f) {
						speech = cue
					}
				}
			}
		case "action":
			if skip || continuation || direction.MatchString(visible) {
				continue
			}
			action := unquotedAction(visible)
			if kind == "character" && actorOnStage(action, forms) {
				return raw
			}
			if kind == "prop" && propOnStage(propActions(visible), object, owner, forms) {
				return raw
			}
		}
	}
	return speech
}

// An action may name someone being carried or the set in the background.
// A literal occurrence of that name cannot prove a prop of the same name.
// Keep possessive item names and vehicle interiors eligible for separate checks.
func conflictsWithCastOrSet(book, key string, lines []SourceLine) bool {
	if key == "" {
		return true
	}
	for _, line := range lines {
		switch line.Suggested {
		case "dialogue", "inner", "voiceover":
			if speaker, _ := speakingName(line.Text); speaker != "" && evidenceKey(speaker) == key {
				return true
			}
		}
	}
	if !strings.Contains(key, "'s ") {
		for _, match := range actorIntroduction.FindAllStringSubmatch(book, -1) {
			full := evidenceKey(match[1] + match[2])
			first, _, _ := strings.Cut(full, " ")
			if key == full || key == first {
				return true
			}
		}
	}
	if vehicleSuffix.MatchString(key) || strings.HasSuffix(key, "hovercar") {
		return false
	}
	for raw := range strings.SplitSeq(book, "\n") {
		if !placePrefix.MatchString(strings.TrimLeft(strings.TrimSpace(raw), "#*_ \t")) {
			continue
		}
		for _, place := range headingPlaces(raw) {
			if evidenceKey(place) == key {
				return true
			}
		}
	}
	return false
}

func evidenceKey(value string) string {
	return strings.Join(strings.FieldsFunc(subjectKey(value), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && r != '\''
	}), " ")
}

var reportedActor = regexp.MustCompile(`(?i)[?？]|\b(?:if|unless|imagine[sd]?|recalls?|claims?|mentions?)\b`)

func actorOnStage(line string, forms []string) bool {
	for _, sentence := range actionSentence.FindAllString(line, -1) {
		if !reportedActor.MatchString(sentence) && actorInAction(sentence, forms) {
			return true
		}
	}
	return false
}

func actorInAction(line string, forms []string) bool {
	text := subjectKey(line)
	for _, form := range forms {
		name := subjectKey(form)
		for start := 0; start < len(text); {
			i := strings.Index(text[start:], name)
			if i < 0 {
				break
			}
			i += start
			start = i + len(name)
			if hanActor.MatchString(name) {
				if hanStart.MatchString(text[:i]) && hanAction.MatchString(text[start:]) {
					return true
				}
				continue
			}
			prefix, tail := text[:i], text[start:]
			if actionStart.MatchString(prefix) && actorAction.MatchString(tail) {
				return true
			}
			if carriedActor.MatchString(prefix) && carriedTail.MatchString(tail) ||
				carriedAlong.MatchString(prefix) && onBack.MatchString(tail) {
				return true
			}
		}
	}
	return false
}

func propOnStage(line, object, owner string, forms []string) bool {
	if object == "" {
		return false
	}
	text := " " + evidenceKey(line) + " "
	if owner == "" {
		if strings.ContainsFunc(object, func(c rune) bool { return unicode.Is(unicode.Han, c) }) {
			return strings.Contains(text, object)
		}
		return strings.Contains(text, " "+object+" ")
	}
	devices := namedDevices(line)
	for _, form := range forms {
		name := evidenceKey(form)
		if name == "" {
			continue
		}
		if strings.Contains(text, " "+object+" of "+name+" ") {
			return true
		}
		for rest := text; rest != ""; {
			_, tail, ok := strings.Cut(rest, " "+name+"'s "+object)
			if !ok {
				break
			}
			if strings.HasPrefix(tail, " ") && !accessorySuffix.MatchString(tail) {
				return true
			}
			rest = tail
		}
		for _, d := range devices {
			if name == evidenceKey(d.actor) && object == evidenceKey(d.object) {
				return true
			}
		}
		if singleActorUse(line, name, object) {
			return true
		}
		for _, clause := range strings.FieldsFunc(subjectKey(line), func(r rune) bool { return strings.ContainsRune(".!?:;", r) }) {
			clause = strings.TrimSpace(clause)
			// Accept a short setting followed by a named actor, but never
			// strip an arbitrary clause referring to another speaker.
			if intro := settingIntro.FindString(clause); intro != "" && !uncertainItem.MatchString(intro) {
				clause = strings.TrimPrefix(clause, intro)
			}
			tail, ok := strings.CutPrefix(evidenceKey(clause), name+" ")
			if !ok {
				continue
			}
			if before, after, found := strings.Cut(tail+" ", " "+object+" "); found && ownerUse.MatchString(before+" ") && !accessorySuffix.MatchString(" "+after) {
				return true
			}
		}
	}
	return false
}

var (
	posture        = regexp.MustCompile(`(?i)^(?:sits?|stands?|walks?|climbs?|leans?|turns?|smiles?|smirks?|grins?|laughs?|runs?|kneels?|drops?|falls?|collapses?|steps?|rushes?|stops?|waits?|adjusts?)\b`)
	competingActor = regexp.MustCompile(`\b[A-Z][A-Za-z]+\b|(?i:\b(?:he|she|they|him|them|someone|somebody|everyone|anyone|another|who|woman|man|boy|girl|people|strangers?|friends?|child|sister|brother|father|mother|wife|husband|colleague|neighbor|guard|partner|driver|customer|passenger|tells?|says?|mentions?|explains?|hands?|borrows?|lends?|gives?|watches?|beside|near|behind|alongside|not|never|without|his|her|their)\b)|[!?;:"“”]`)
	useEnding      = regexp.MustCompile(`(?i)(?:,|,?\s+(?:but|when|as)|\b(?:checks?|checking|holds?|holding|opens?|opening|wears?|wearing|rolling|takes? out|taking out|plays? with|playing with|pulls? out|raises?|raising|steps? out of|picks? up|uses?|using|adjusts?|adjusting|reaches for|looks? at|stares? at|clutches|clutching))$`)
	itemAction     = regexp.MustCompile(`^(?:slips?|falls?|drops?|rings?|buzzes?|vibrates?|flashes?|lights? up|breaks?)\b`)
)

// Allow a single subject's uninterrupted action or an immediately following
// object action in the same paragraph. Do not follow a change of actor.
func singleActorUse(line, name, object string) bool {
	if !isLatinName(strings.Fields(name)[0]) {
		return false
	}
	start := regexp.MustCompile(`(?i)(?:^|[.!?,;:]\s+)` + regexp.QuoteMeta(name) + `\s+`)
	for _, pos := range start.FindAllStringIndex(line, -1) {
		action := line[pos[1]:]
		if !posture.MatchString(action) {
			continue
		}
		for _, pronoun := range []string{"his", "her", "their"} {
			mention := regexp.MustCompile(`(?i)\b` + pronoun + ` (?:own )?` + strings.ReplaceAll(regexp.QuoteMeta(object), " ", `[-\s]+`) + `\b`)
			use := mention.FindStringIndex(action)
			if use == nil || use[0] > 145 || accessorySuffix.MatchString(action[use[1]:]) {
				continue
			}
			bodyPart := regexp.MustCompile(`(?i)\b` + pronoun + ` (?:hand|arm|wrist|head|collar|knees?|feet|face)\b`)
			context := strings.TrimSpace(bodyPart.ReplaceAllString(action[:use[0]], ""))
			if competingActor.MatchString(context) {
				continue
			}
			if !strings.Contains(context, ".") && useEnding.MatchString(context) {
				return true
			}
			if strings.HasSuffix(context, ".") && strings.Count(context, ".") == 1 && itemAction.MatchString(evidenceKey(action[use[1]:])) {
				return true
			}
		}
	}
	return false
}
