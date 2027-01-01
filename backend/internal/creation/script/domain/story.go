package domain

import (
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

type storyName struct {
	SceneSubject
	start, end int
}

// A person's name embedded in a possessive prop label is not the actor
// operating it. Retain both dictionary hits for review, but use the full prop
// phrase as the predicate's object when that phrase is unambiguous.
func (idx SubjectIndex) possessiveProp(a, b SceneMatch) (SceneMatch, bool) {
	if a.Quote.End < b.Quote.End {
		a, b = b, a
	}
	if a.Quote.Start != b.Quote.Start || len(a.Candidates) != 1 || len(b.Candidates) != 1 ||
		idx.Entries[a.Candidates[0]].Kind != "prop" || idx.Entries[b.Candidates[0]].Kind != "character" {
		return SceneMatch{}, false
	}
	return a, strings.HasPrefix(subjectKey(a.Quote.Text), subjectKey(b.Quote.Text)+"'s ")
}

// storyNames leaves homonyms and partially overlapping aliases unresolved.
func (idx SubjectIndex) storyNames(line SceneLine) []storyName {
	hits := idx.Matches(line)
	var names []storyName
	for i := 0; i < len(hits); {
		h := hits[i]
		i++
		if h.Quote.Field != "text" {
			continue
		}
		end := h.Quote.End
		ambiguous := len(h.Candidates) != 1
		for i < len(hits) && hits[i].Quote.Start < end {
			alt := hits[i]
			if prop, ok := idx.possessiveProp(h, alt); ok && !ambiguous {
				h = prop
			} else if len(alt.Candidates) != 1 || ambiguous || alt.Candidates[0] != h.Candidates[0] {
				ambiguous = true
			}
			end = max(end, alt.Quote.End)
			i++
		}
		if !ambiguous {
			names = append(names, storyName{idx.Entries[h.Candidates[0]], h.Quote.Start, end})
		}
	}
	return names
}

// StoryContext carries only explicit screenplay directions across scene
// headings within an episode. Prose, dialogue and inline cuts stay local.
type StoryContext struct {
	flashback bool
	scene     string
	// At most one intervening reply can separate a speaker from an action.
	dialogue [2]SceneLine
}

var (
	beginFlashback = regexp.MustCompile(`(?i)^(?:BEGIN FLASHBACK|FLASHBACK BEGINS)(?:$|[ .:：–—(-])`)
	endFlashback   = regexp.MustCompile(`(?i)^(?:BACK TO PRESENT|END (?:OF )?FLASHBACK|FLASHBACK ENDS)(?:$|[.:：–—]| (?:[–—(-]))`)
)

// Advance follows transitions even when a scene is filtered or already reviewed.
func (c *StoryContext) Advance(line SceneLine) string {
	if line.Type == "dialogue" && line.Speaker != "" && !strings.ContainsAny(line.Speaker, "(（") {
		c.dialogue = [2]SceneLine{line, c.dialogue[0]}
	} else {
		c.dialogue = [2]SceneLine{}
	}
	if line.Type == "heading" || line.Type == "action" {
		label := displayLine(line.Text)
		switch {
		case endFlashback.MatchString(label):
			c.flashback = false
			c.scene = "present"
		case beginFlashback.MatchString(label):
			c.flashback = !strings.Contains(strings.ToUpper(label), "END FLASHBACK")
		}
	}
	if line.Type == "heading" {
		c.scene = storyFrame(line.Text, "present")
	}
	if c.flashback {
		return "flashback"
	}
	if c.scene == "" {
		return "present"
	}
	return c.scene
}

func storyFrame(text, base string) string {
	label := strings.ToUpper(strings.TrimSpace(displayLine(text)))
	switch {
	case endFlashback.MatchString(label):
		return "present"
	case beginFlashback.MatchString(label), startsWithAny(label, "FLASHBACK:", "QUICK FLASHBACK:", "FLASHBACK –", "FLASHBACK -"):
		return "flashback"
	case strings.Contains(text, "回到现实") || strings.Contains(text, "闪回结束") || strings.Contains(text, "梦醒"):
		return "present"
	case strings.Contains(text, "闪回") || strings.Contains(text, "回忆"):
		return "flashback"
	case strings.Contains(text, "梦境") || strings.Contains(text, "梦中"):
		return "dream"
	case strings.Contains(text, "计划") || strings.Contains(text, "打算") || strings.Contains(text, "准备把") || strings.Contains(text, "假如") || strings.Contains(text, "如果") || strings.Contains(text, "设想"):
		return "plan"
	}
	return base
}

func startsWithAny(text string, words ...string) bool {
	for _, w := range words {
		if strings.HasPrefix(text, w) {
			return true
		}
	}
	return false
}

var cueQualifier = regexp.MustCompile(`(?i)\s*[(（](?:V\.?O\.?|O\.?S\.?|CONT['’]?D|ON (?:PHONE|TERMINAL)|电话|画外音|旁白|内心)[)）]$`)

func (idx SubjectIndex) speakerCandidates(cue string) (string, []uuid.UUID, bool) {
	key := subjectKey(strings.TrimSpace(cue))
	if exact := idx.ids[key]; len(exact) > 0 {
		return key, exact, false
	}
	name := cueQualifier.ReplaceAllString(key, "")
	if exact := idx.ids[name]; len(exact) > 0 {
		return name, exact, false
	}
	ids := idx.shortCues[name]
	return name, ids, len(ids) > 0
}

// Suggestions binds explicit cues to the current edition's stable identities.
// Nothing here writes a review, allocates a new subject or establishes coverage.
func (idx SubjectIndex) Suggestions(lines []SceneLine, decided SceneDecision) []OccurrenceDecision {
	return idx.SuggestionsAfter(lines, decided, SceneLine{}, &StoryContext{})
}

// SuggestionsAfter also accepts the preceding action when reading a passage at a time.
func (idx SubjectIndex) SuggestionsAfter(lines []SceneLine, decided SceneDecision, prior SceneLine, context *StoryContext) []OccurrenceDecision {
	if decided.Status == "verified" || decided.Status == "failed" {
		for _, line := range lines {
			context.Advance(line)
		}
		return nil
	}
	var out []OccurrenceDecision
	seen := map[occurrenceKey]bool{}
	for _, f := range decided.Facts {
		k := occurrenceKey{subject: f.SubjectID, relation: f.Relation, polarity: f.Polarity, narrative: f.Narrative}
		if f.ObjectID != nil {
			k.object = *f.ObjectID
		}
		seen[k] = true
	}
	for _, line := range lines {
		recent := context.dialogue
		frame := context.Advance(line)
		if line.Type == "heading" {
			prior = SceneLine{}
			continue
		}
		before := prior
		prior = line
		if slices.Contains(decided.Reviewed, line.Key) {
			context.dialogue = [2]SceneLine{}
			continue
		}
		narrative := storyFrame(line.Text, frame)
		add := func(s SceneSubject, r string, o uuid.UUID, polarity string, q SceneQuote) {
			k := occurrenceKey{subject: s.ID, relation: r, object: o, polarity: polarity, narrative: narrative}
			if seen[k] || len(out) >= 512 || q.End-q.Start > 360 || q.End <= q.Start {
				return
			}
			f := OccurrenceDecision{Kind: s.Kind, SubjectID: s.ID, Relation: r, Narrative: narrative, Polarity: polarity, Quotes: []SceneQuote{q}}
			if o != uuid.Nil {
				f.ObjectID = &o
			}
			if idx.validRelation(f) {
				out = append(out, f)
				seen[k] = true
			}
		}
		if line.Speaker != "" {
			_, ids, _ := idx.speakerCandidates(line.Speaker)
			if line.BoundID != nil {
				ids = []uuid.UUID{*line.BoundID}
			}
			if len(ids) == 1 && idx.Entries[ids[0]].Kind == "character" {
				// Even an explicitly bound speaker can be off camera.
				speaker := line.speakerQuote()
				actor := idx.Entries[ids[0]]
				add(actor, "voice", uuid.Nil, "positive", speaker)
				if aside, label := directedDevice(line.Text); label != "" && (line.Type == "dialogue" || line.Type == "voiceover") {
					objects := idx.ids[subjectKey(label)]
					if len(objects) == 1 && idx.Entries[objects[0]].Kind == "prop" && line.CheckQuote(speaker) {
						count := len(out)
						add(actor, "uses", objects[0], "positive", SceneQuote{LineKey: line.Key, Field: "text", End: utf8.RuneCountInString(aside), Text: aside})
						if len(out) > count {
							out[count].Quotes = append(out[count].Quotes, speaker)
						}
					}
				}
			}
		}
		if line.Type == "action" && !strings.ContainsAny(line.Text, `"“”「」『』`) {
			for _, bounds := range actionSentence.FindAllStringIndex(line.Text, -1) {
				sentence := line.Text[bounds[0]:bounds[1]]
				if action, ok := idx.personalPropAction(strings.TrimSpace(sentence)); ok {
					start := utf8.RuneCountInString(line.Text[:bounds[0]])
					add(action.actor, action.kind, action.target.ID, "positive", SceneQuote{
						LineKey: line.Key, Field: "text", Start: start, End: start + utf8.RuneCountInString(sentence), Text: sentence,
					})
				}
			}
		}
		names := idx.storyNames(line)
		for _, r := range idx.interpretActions(line, before, names, frame) {
			count := len(out)
			add(r.actor, r.kind, r.target.ID, r.polarity, r.proof)
			if len(out) > count && r.context {
				out[count].Quotes = append(out[count].Quotes, r.antecedent)
			}
		}
		if len(names) == 0 {
			continue
		}
		text := []rune(line.Text)
		// Keep predicates within the same sentence. Dialogue content is reported speech.
		for i, n := range names {
			lo, hi := n.start, n.end
			for lo > 0 && n.start-lo < 360 && !strings.ContainsRune("。！？”；.!?;\n", text[lo-1]) {
				lo--
			}
			for hi < len(text) && hi-lo < 360 && !strings.ContainsRune("。！？；.!?;\n", text[hi]) {
				hi++
			}
			if hi-lo > 360 {
				continue
			}
			q := SceneQuote{LineKey: line.Key, Field: "text", Start: lo, End: hi, Text: string(text[lo:hi])}
			before, after := string(text[lo:n.start]), strings.TrimSpace(string(text[n.end:hi]))
			emit := func(r string, o uuid.UUID) { add(n.SceneSubject, r, o, "positive", q) }
			if line.Type != "action" || strings.ContainsAny(before, "“「『") || strings.Contains(before, "传闻") || strings.Contains(before, "谎称") || strings.Contains(before, "以为") || strings.Contains(before, "听说") || strings.Contains(before, "提到") || strings.Contains(before, "想起") {
				emit("mentioned", uuid.Nil)
				continue
			}
			if startsWithAny(after, "没有出现", "并未出现", "不在场", "未到场", "没有到场") {
				add(n.SceneSubject, "visible", uuid.Nil, "negative", q)
				continue
			}
			if startsWithAny(after, "的声音", "在电话里", "的画外音") {
				emit("voice", uuid.Nil)
				continue
			}
			if n.Kind != "character" {
				if n.Kind == "prop" && separatorIsDeclarative(text, hi) {
					if r, ok := idx.shortPropAction(names[:i], n, text, q, recent); ok {
						count := len(out)
						add(r.actor, r.kind, n.ID, "positive", q)
						if len(out) > count {
							out[count].Quotes = append(out[count].Quotes, r.antecedent)
						}
					}
				}
				continue
			}
			if startsWithAny(after, "走进", "走出", "跑进", "站在", "坐在", "出现在", "推门", "转身", "握住", "拿起", "接过", "递给", "打开", "冲进", "入场", "离开") {
				emit("visible", uuid.Nil)
			}
			if i+1 >= len(names) || names[i+1].end > hi {
				continue
			}
			b := names[i+1]
			mid := strings.TrimSpace(string(text[n.end:b.start]))
			tail := string(text[b.end:hi])
			if withoutPosture(before) == "" && separatorIsDeclarative(text, hi) && !strings.ContainsAny(line.Text, `"“”「」『』`) {
				if relation := englishAction(mid, b.SceneSubject, tail); relation != "" && (strings.TrimSpace(before) == "" || relation == "holds") {
					emit(relation, b.ID)
				}
			}
			if b.Kind == "prop" {
				switch mid {
				case "握住", "握着", "拿起", "拿着", "接过", "持有", "收起", "戴上", "捡起":
					emit("holds", b.ID)
				case "使用", "用", "打开", "启动":
					emit("uses", b.ID)
				case "丢失", "失去", "放下", "扔掉":
					add(n.SceneSubject, "holds", b.ID, "negative", q)
				case "把", "将":
					if i+2 < len(names) && names[i+2].end <= hi {
						c := names[i+2]
						if c.Kind == "character" && c.ID != n.ID && slices.Contains([]string{"递给", "交给", "交给了", "转交给", "还给", "送给"}, string(text[b.end:c.start])) {
							emit("hands_over", b.ID)
							add(c.SceneSubject, "holds", b.ID, "positive", q)
						}
					}
				}
			}
			switch mid {
			case "得知", "发现", "知道", "认出":
				emit("learns", b.ID)
			case "背叛了", "背叛":
				emit("betrays", b.ID)
			case "保护", "救下":
				emit("protects", b.ID)
			case "欺骗", "欺骗了":
				emit("deceives", b.ID)
			case "是":
				if startsWithAny(tail, "的父亲", "的母亲", "的爸爸", "的妈妈") {
					emit("parent_of", b.ID)
				}
			case "与", "和":
				switch {
				case startsWithAny(tail, "结盟", "联手", "达成同盟"):
					emit("allies", b.ID)
				case startsWithAny(tail, "反目", "决裂", "成为敌人"):
					emit("opposes", b.ID)
				case startsWithAny(tail, "结婚", "成婚", "是夫妻"):
					emit("spouse", b.ID)
				case startsWithAny(tail, "离婚"):
					add(n.SceneSubject, "spouse", b.ID, "negative", q)
				case startsWithAny(tail, "是兄妹", "是姐弟", "是姐妹", "是兄弟"):
					emit("siblings", b.ID)
				}
			}
		}
	}
	return out
}

// A personal action may resolve a short cue only when the same name
// also resolves exactly one labelled device. Never bind a bare "the phone",
// or treat looking at a device as operating it.
func (idx SubjectIndex) personalPropAction(sentence string) (interpretation, bool) {
	if sentence == "" || strings.ContainsAny(sentence, "?？") {
		return interpretation{}, false
	}
	text := strings.TrimRight(sentence, ".!")
	var actor, noun, relation string
	if d, ok := namedDeviceAction(text); ok {
		actor, noun, relation = d.actor, d.object, d.relation
	} else if m := subjectObject.FindStringSubmatch(text); m != nil && strings.HasPrefix(text, m[0]) &&
		propTail.MatchString(strings.TrimSpace(text[len(m[0]):])) {
		actor, noun = m[1], m[2]
		verb := strings.Fields(m[0][len(actor):])[0]
		switch strings.ToLower(verb) {
		case "raises", "holds", "lifts", "grabs", "clutches", "retrieves", "pulls":
			relation = "holds"
		case "checks", "taps", "opens", "uses", "speak", "speaks", "dials":
			relation = "uses"
		}
	}
	if relation == "" || nonOwner.MatchString(actor) || propActions(sentence) != sentence {
		return interpretation{}, false
	}
	key, people, _ := idx.speakerCandidates(actor)
	props := idx.ids[key+"'s "+subjectKey(noun)]
	if len(people) != 1 || len(props) != 1 {
		return interpretation{}, false
	}
	if alternatives := idx.shortCues[key]; len(alternatives) > 0 && (len(alternatives) != 1 || alternatives[0] != people[0]) {
		return interpretation{}, false
	}
	a, b := idx.Entries[people[0]], idx.Entries[props[0]]
	return interpretation{actor: a, target: b, kind: relation}, a.Kind == "character" && b.Kind == "prop"
}

func (line SceneLine) speakerQuote() SceneQuote {
	return SceneQuote{LineKey: line.Key, Field: "speaker", End: utf8.RuneCountInString(line.Speaker), Text: line.Speaker}
}

var (
	actorPosture  = regexp.MustCompile(`(?i)^(?:sprawled|seated|sitting|lying|kneeling) on (?:the|a) (?:(?:cold|wet|hard|muddy|wooden|stone|concrete) )?(?:ground|floor|pavement|steps|bed|chair),\s+`)
	holdingManner = regexp.MustCompile(`^(?:weakly|slowly|quickly|carefully|gently) `)
	plainDevice   = regexp.MustCompile(`(?i)^(?:an? |the )?` + communicationDevice + `$`)
)

func withoutPosture(text string) string {
	text = strings.TrimLeft(text, " \t")
	return strings.TrimSpace(text[len(actorPosture.FindString(text)):])
}

// A shortened subject needs either the full name in the previous sentence
// or, for holding a named prop, a nearby on-scene speaker cue. Both proofs
// stay on the suggestion, without registering an alias or naming an owner.
func (idx SubjectIndex) shortPropAction(prior []storyName, prop storyName, text []rune, q SceneQuote, recent [2]SceneLine) (interpretation, bool) {
	if (q.Start > 0 && text[q.Start-1] != '.') || len(text) > 360 || strings.ContainsAny(string(text), `"“”「」『』`) {
		return interpretation{}, false
	}
	cue, verb, ok := strings.Cut(withoutPosture(string(text[q.Start:prop.start])), " ")
	name := subjectKey(cue)
	ids := idx.shortCues[name]
	if !ok || len(ids) != 1 || len(idx.ids[name]) != 0 || nonOwner.MatchString(name) || nonActor.MatchString(name) || !isLatinName(cue) {
		return interpretation{}, false
	}
	relation := englishAction(verb, prop.SceneSubject, string(text[prop.end:q.End]))
	if relation == "" {
		return interpretation{}, false
	}
	if q.Start == 0 {
		if relation != "holds" || len(strings.Fields(prop.Name)) < 2 || nonOwner.MatchString(prop.Name) || plainDevice.MatchString(prop.Name) ||
			strings.Contains(subjectKey(prop.Name), "'s ") || !strings.EqualFold(prop.Name, string(text[prop.start:prop.end])) ||
			propActions(q.Text) != q.Text {
			return interpretation{}, false
		}
		for _, speaker := range recent {
			if !strings.EqualFold(speaker.Speaker, cue) {
				continue
			}
			quote := speaker.speakerQuote()
			if !speaker.CheckQuote(quote) || (speaker.BoundID != nil && *speaker.BoundID != ids[0]) {
				break
			}
			return interpretation{actor: idx.Entries[ids[0]], kind: relation, antecedent: quote}, true
		}
		return interpretation{}, false
	}
	for _, n := range prior {
		if n.ID != ids[0] || n.end >= q.Start || strings.ContainsAny(string(text[n.end:q.Start-1]), ".!?;\n") {
			continue
		}
		full := string(text[n.start:n.end])
		if strings.EqualFold(n.Name, full) {
			quote := SceneQuote{LineKey: q.LineKey, Field: "text", Start: n.start, End: n.end, Text: full}
			return interpretation{actor: n.SceneSubject, kind: relation, antecedent: quote}, true
		}
	}
	return interpretation{}, false
}

// Keep suggestions local to explicit, declarative action clauses. An owner
// in a possessive phrase never supplies a holds/hands_over assertion.
func separatorIsDeclarative(text []rune, hi int) bool {
	return hi == len(text) || (text[hi] != '?' && text[hi] != '？')
}

var liftDirection = regexp.MustCompile(`^(?:[A-Z][A-Z’'-]+ )?(?i:upwards?)\b`)

var usesBodyToLift = regexp.MustCompile(`^uses (?:his|her|their) (?:[a-z]+ )?(?:shoulders?|arms?|hands?) to (?:hoist|lift)$`)

// Do not mistake the first words of another item (a phone case, a
// photograph, etc.) for the object of the verb.
var propTail = regexp.MustCompile(`(?i)^(?:$|[,;:]|\s*(?:and|from|with|while|as|in|to|at|against|by|beside|before|after|on|under|near|up|down|out|away|for|then|again|sealed in)\b)`)

func englishAction(mid string, target SceneSubject, tail string) string {
	v := strings.ToLower(mid)
	if target.Kind == "prop" {
		if !propTail.MatchString(strings.TrimSpace(tail)) || uncertainItem.MatchString(tail) {
			return ""
		}
		if !strings.Contains(subjectKey(target.Name), "'s ") {
			for _, article := range []string{" the", " a", " an"} {
				if strings.HasSuffix(v, article) {
					v = strings.TrimSuffix(v, article)
					break
				}
			}
		}
		switch v {
		case "taps on", "frantically taps on", "taps", "uses", "activates", "operates", "presses", "checks", "answers", "swipes":
			return "uses"
		}
		switch v[len(holdingManner.FindString(v)):] {
		case "holds", "holds up", "pulls out", "grips", "picks up", "carries", "grasps", "snatches", "grabs", "clutches":
			return "holds"
		}
	}
	if target.Kind == "character" {
		switch v {
		case "protects", "rescues", "saves", "shields":
			return "protects"
		case "betrays":
			return "betrays"
		case "deceives":
			return "deceives"
		case "impersonates":
			return "impersonates"
		case "is married to":
			return "spouse"
		}
		if usesBodyToLift.MatchString(v) && liftDirection.MatchString(strings.TrimSpace(tail)) {
			return "protects"
		}
	}
	return ""
}

// CandidateLine keeps provisional speech separate from named mentions.
func CandidateLine(line SourceLine) SceneLine {
	out := SceneLine{Key: line.Key, Start: line.Start, End: line.End, Type: line.Suggested, Text: line.Text}
	if line.Suggested != "action" && line.Suggested != "heading" {
		if who, body, ok := splitSpeech(line.Text); ok {
			out.Speaker = who
			out.Text = body
		}
	}
	return out
}
