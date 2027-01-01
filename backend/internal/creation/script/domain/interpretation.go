package domain

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

type interpretation struct {
	actor, target     SceneSubject
	kind, polarity    string
	context           bool
	proof, antecedent SceneQuote
}

// Only resolve adjacent narration. Never borrow a speaker from another scene,
// reported speech, or an ambiguous set of antecedents.
func (idx SubjectIndex) interpret(line, prior SceneLine, names []storyName, frame string) (interpretation, bool) {
	r := interpretation{polarity: "positive"}
	if line.Type != "action" || utf8.RuneCountInString(line.Text) > 360 {
		return r, false
	}
	text := strings.TrimSpace(strings.TrimRight(line.Text, "。！"))
	if strings.ContainsAny(text, "。！？?；“”「」\n") {
		return r, false
	}
	for _, cue := range []string{"据说", "传闻", "谎称", "假称", "以为", "听说", "假装", "或许", "可能", "难道", "并非为了"} {
		if strings.Contains(text, cue) {
			return r, false
		}
	}
	var refs []storyName
	if strings.ContainsAny(text, "他她") || strings.Contains(text, "前者") || strings.Contains(text, "后者") {
		if prior.Type != "action" || storyFrame(prior.Text, frame) != storyFrame(line.Text, frame) || utf8.RuneCountInString(prior.Text) > 360 || strings.ContainsAny(prior.Text, "“”「」？?") {
			return r, false
		}
		refs = idx.storyNames(prior)
		if len(refs) == 0 || len(refs) > 2 || len(idx.Matches(prior)) != len(refs) {
			return r, false
		}
		for _, n := range refs {
			if n.Kind != "character" {
				return r, false
			}
		}
		if refs[0].start != 0 {
			return r, false
		}
		if len(refs) == 2 {
			bridge := string([]rune(prior.Text)[refs[0].end:refs[1].start])
			if bridge != "和" && bridge != "与" && bridge != "、" {
				return r, false
			}
		}
	}
	// Replace names with role markers only in the local predicate, never in source quotes.
	if strings.ContainsAny(text, "①②③④") {
		return r, false
	}
	var people []SceneSubject
	raw := []rune(line.Text)
	offset := 0
	var clause strings.Builder
	for _, n := range names {
		if n.Kind != "character" {
			continue
		}
		clause.WriteString(string(raw[offset:n.start]))
		people = append(people, n.SceneSubject)
		if len(people) > 2 {
			return r, false
		}
		clause.WriteRune('①' + rune(len(people)-1))
		offset = n.end
	}
	clause.WriteString(string(raw[offset:]))
	text = strings.TrimSpace(strings.TrimRight(clause.String(), "。！"))
	resolve := func(token rune) SceneSubject {
		switch token {
		case '①', '②':
			i := int(token - '①')
			if i < len(people) {
				return people[i]
			}
		case '他', '她':
			if len(refs) == 1 {
				r.context = true
				return refs[0].SceneSubject
			}
		case '③', '④':
			if len(refs) == 2 {
				r.context = true
				if token == '③' {
					return refs[0].SceneSubject
				}
				return refs[1].SceneSubject
			}
		}
		return SceneSubject{}
	}
	text = strings.ReplaceAll(strings.ReplaceAll(text, "前者", "③"), "后者", "④")
	chars := []rune(text)
	if len(chars) < 3 {
		return r, false
	}
	r.actor = resolve(chars[0])
	if r.actor.Kind != "character" {
		return r, false
	}
	for i := 2; i < len(chars); i++ {
		r.target = resolve(chars[i])
		if r.target.Kind != "character" || r.target.ID == r.actor.ID {
			continue
		}
		mid, tail := string(chars[1:i]), string(chars[i+1:])
		switch mid {
		case "替", "为了保护", "为了救", "为保护", "为救", "为了掩护":
			if mid == "替" && startsWithAny(tail, "报仇", "复仇", "雪恨") {
				r.kind = "revenge_motive"
			} else if mid != "替" && (tail == "" || startsWithAny(tail, "，", ",")) || startsWithAny(tail, "扛下罪名", "顶罪", "挡下子弹", "背下黑锅", "销毁证据") {
				r.kind = "shield_motive"
			}
		case "为了给", "为了替", "为":
			if startsWithAny(tail, "报仇", "复仇", "雪恨") {
				r.kind = "revenge_motive"
			}
		case "冒充", "假扮", "伪装成":
			if tail == "" {
				r.kind = "impersonates"
			}
		case "原来就是", "其实就是", "的真实身份是", "的真身是", "正是", "竟是", "竟然是":
			if tail == "" {
				r.kind = "identity_reveal"
			}
		case "并不是", "并非", "并非真正的":
			if tail == "" {
				r.kind = "identity_reveal"
				r.polarity = "negative"
			}
		case "背叛了", "背叛":
			if r.context && tail == "" {
				r.kind = "betrays"
			}
		case "救下", "保护":
			if r.context && tail == "" {
				r.kind = "protects"
			}
		}
		if r.kind != "" {
			return r, true
		}
	}
	return r, false
}

// Keep sentence offsets in the original line. A quote or a change in narrative
// scope must not turn reported speech into an assertion.
func (idx SubjectIndex) interpretActions(line, prior SceneLine, names []storyName, frame string) []interpretation {
	if line.Type != "action" || strings.ContainsAny(line.Text, "“”「」『』\"") || utf8.RuneCountInString(line.Text) > 360 {
		return nil
	}
	proof := func(l SceneLine, start int) SceneQuote {
		return SceneQuote{LineKey: l.Key, Field: "text", Start: start, End: start + utf8.RuneCountInString(l.Text), Text: l.Text}
	}
	var out []interpretation
	previous := proof(prior, 0)
	runes := []rune(line.Text)
	start := 0
	for i, c := range runes {
		if i+1 < len(runes) && !strings.ContainsRune("。！？；?", c) {
			continue
		}
		part := line
		if start != 0 || i+1 < len(runes) {
			part.Text = string(runes[start : i+1])
			names = idx.storyNames(part)
		}
		current := proof(part, start)
		if r, ok := idx.interpret(part, prior, names, frame); ok {
			r.proof = current
			r.antecedent = previous
			out = append(out, r)
		}
		prior, previous, start = part, current, i+1
	}
	return out
}

func (idx SubjectIndex) actionCharacter(name string) (SceneSubject, bool) {
	if nonOwner.MatchString(name) || nonActor.MatchString(name) || cueQualifier.MatchString(name) {
		return SceneSubject{}, false
	}
	key, ids, _ := idx.speakerCandidates(name)
	if len(ids) != 1 {
		return SceneSubject{}, false
	}
	if short := idx.shortCues[key]; len(short) > 0 && (len(short) != 1 || short[0] != ids[0]) {
		return SceneSubject{}, false
	}
	person := idx.Entries[ids[0]]
	return person, person.Kind == "character"
}

var (
	// A gaze may address a third person before the same actor hands over an item.
	gazeBeforeHandover    = regexp.MustCompile(`^(.+?) (?:looks|glares|smiles|glances|stares) at (.+?)(?: with [a-z]+(?: [a-z]+)?)? and$`)
	recipientFirst        = regexp.MustCompile(`^(.+?) ((?:the|a|an) .+)$`)
	walkingDuringHandover = regexp.MustCompile(` as (?:she|he|they) (?:(?:walks?|runs?|strides?|moves?|steps?) (?:on|away|forward|past)|continues? (?:her|his|their) (?:[a-z]+ )?(?:walk|run|pace|stride))$`)
)

// handoverActions only suggests custody. Both people and every article-led
// noun phrase must resolve in this edition. A partial item name, an offer or
// a personal device without an owner is insufficient.
func (idx SubjectIndex) handoverActions(sentence string) []interpretation {
	source, rest, ok := strings.Cut(subjectKey(strings.TrimRight(sentence, ".!")), " hands ")
	if !ok || propActions(sentence) != sentence {
		return nil
	}
	if gaze := gazeBeforeHandover.FindStringSubmatch(source); gaze != nil {
		if _, ok := idx.actionCharacter(gaze[2]); !ok {
			return nil
		}
		source = gaze[1]
	}
	giver, ok := idx.actionCharacter(source)
	if !ok {
		return nil
	}
	if loc := walkingDuringHandover.FindStringIndex(rest); loc != nil {
		rest = rest[:loc[0]]
	}
	items, recipient, ok := strings.Cut(rest, " to ")
	if ok {
		items = strings.TrimPrefix(items, "over ")
	} else {
		parts := recipientFirst.FindStringSubmatch(rest)
		if parts == nil {
			return nil
		}
		recipient, items = parts[1], parts[2]
	}
	receiver, ok := idx.actionCharacter(recipient)
	if !ok || giver.ID == receiver.ID {
		return nil
	}
	var facts []interpretation
	for phrase := range strings.SplitSeq(items, " and ") {
		article, label, ok := strings.Cut(phrase, " ")
		if !ok || (article != "a" && article != "an" && article != "the") || plainDevice.MatchString(label) {
			return nil
		}
		ids := idx.ids[label]
		if len(ids) != 1 || idx.Entries[ids[0]].Kind != "prop" {
			return nil
		}
		item := idx.Entries[ids[0]]
		facts = append(facts,
			interpretation{actor: giver, target: item, kind: "hands_over"},
			interpretation{actor: receiver, target: item, kind: "holds"},
		)
	}
	return facts
}
