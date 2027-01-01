package application

import (
	"encoding/base64"
	"encoding/json"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

// OccurrenceQuery scopes both the count and the cursor. Queue mode is reserved
// for the creator editor, not for presenting unverified details as evidence.
type OccurrenceQuery struct {
	Timeline       bool       `json:"timeline,omitempty"`
	SubjectID      *uuid.UUID `json:"subject_id,omitempty"`
	EpisodeID      *uuid.UUID `json:"episode_id,omitempty"`
	SceneKey       *uuid.UUID `json:"scene_key,omitempty"`
	Relation       string     `json:"relation,omitempty"`
	Narrative      string     `json:"narrative,omitempty"`
	ThroughEpisode *uuid.UUID `json:"through_episode,omitempty"`
	ThroughScene   *uuid.UUID `json:"through_scene,omitempty"`
	Queue          bool       `json:"queue,omitempty"`
	Cursor         string     `json:"cursor,omitempty"`
	Limit          int        `json:"limit,omitempty"`
}

// ReviewCoverage counts outstanding input, independently of recognition accuracy.
type ReviewCoverage struct {
	Episodes         int         `json:"episodes"`
	Missing          []uuid.UUID `json:"missing_structures"`
	Unassigned       int         `json:"unassigned"`
	Scenes           int         `json:"scenes"`
	Verified         int         `json:"verified"`
	Failed           int         `json:"failed"`
	Lines            int         `json:"lines"`
	Reviewed         int         `json:"reviewed"`
	UnboundSpeakers  int         `json:"unbound_speakers"`
	UncheckedActions int         `json:"unchecked_actions"`
	Complete         bool        `json:"complete"`
}

// LocatedQuote distinguishes the containing raw line span from the exact
// structure-field quote, even when the creator edited that field.
type LocatedQuote struct {
	Part        int               `json:"part,omitempty"`
	Kind        string            `json:"kind"`
	ID          uuid.UUID         `json:"id"`
	Quote       domain.SceneQuote `json:"quote"`
	SourceStart int               `json:"source_start"`
	SourceEnd   int               `json:"source_end"`
	Type        string            `json:"type"`
}

// OccurrenceFact is a single assertion. Negative assertions do not imply presence.
type OccurrenceFact struct {
	Automatic bool                 `json:"automatic,omitempty"`
	Previous  *StoryState          `json:"previous,omitempty"`
	Position  ScenePosition        `json:"position"`
	Subject   domain.SceneSubject  `json:"subject"`
	Object    *domain.SceneSubject `json:"object,omitempty"`
	Relation  string               `json:"relation"`
	Narrative string               `json:"narrative"`
	Polarity  string               `json:"polarity"`
	Evidence  []LocatedQuote       `json:"evidence"`
}

// EpisodeProgress describes only the adopted book, without titles or source text.
type EpisodeProgress struct {
	ID         uuid.UUID `json:"episode_id"`
	Number     int       `json:"episode_no"`
	Structured bool      `json:"structured"`
	Scenes     int       `json:"scenes"`
	Verified   int       `json:"verified"`
	Failed     int       `json:"failed"`
	Unassigned int       `json:"unassigned"`
}

// OccurrencePage reports all matching scene counts before slicing by stable order.
type OccurrencePage struct {
	EpisodeProgress []EpisodeProgress     `json:"-"`
	VersionID       uuid.UUID             `json:"script_version_id"`
	Revision        string                `json:"revision"`
	Coverage        ReviewCoverage        `json:"coverage"`
	SceneCount      int                   `json:"scene_count"`
	EpisodeCount    int                   `json:"episode_count"`
	VisibleScenes   int                   `json:"visible_scenes"`
	VoiceScenes     int                   `json:"voice_scenes"`
	MentionScenes   int                   `json:"mention_scenes"`
	Items           []OccurrenceFact      `json:"items"`
	Subjects        []domain.SceneSubject `json:"subjects,omitempty"`
	Queue           []ScenePosition       `json:"queue,omitempty"`
	Next            string                `json:"next_cursor,omitempty"`
}

func (q OccurrenceQuery) valid() bool {
	if q.Limit < 1 || q.Limit > 25 || len(q.Cursor) > 160 || q.SceneKey != nil && q.EpisodeID == nil || q.ThroughScene != nil && q.ThroughEpisode == nil {
		return false
	}
	for _, id := range []*uuid.UUID{q.EpisodeID, q.SceneKey, q.ThroughEpisode, q.ThroughScene, q.SubjectID} {
		if id != nil && *id == uuid.Nil {
			return false
		}
	}
	if q.Queue && (q.Timeline || q.SubjectID != nil || q.Relation != "" || q.Narrative != "") {
		return false
	}
	return slices.Contains([]string{"", "visible", "voice", "mentioned", "holds", "uses", "hands_over", "learns", "parent_of", "siblings", "spouse", "allies", "opposes", "betrays", "deceives", "protects", "shield_motive", "revenge_motive", "impersonates", "identity_reveal"}, q.Relation) && slices.Contains([]string{"", "present", "flashback", "dream", "plan"}, q.Narrative)
}
func (q OccurrenceQuery) cursor(revision string, n int) string {
	q.Cursor = ""
	body, _ := json.Marshal([]any{q, revision, n})
	return base64.RawURLEncoding.EncodeToString([]byte(strconv.Itoa(n) + "." + domain.ContentSHA(body)))
}
func (q OccurrenceQuery) start(revision string) (int, error) {
	if q.Cursor == "" {
		return 0, nil
	}
	data, err := base64.RawURLEncoding.DecodeString(q.Cursor)
	if err != nil {
		return 0, domain.ErrInvalidStructure
	}
	first, _, _ := strings.Cut(string(data), ".")
	n, err := strconv.Atoi(first)
	if err != nil || n < 1 || q.cursor(revision, n) != q.Cursor {
		return 0, ErrConflict
	}
	return n, nil
}
func (q OccurrenceQuery) match(d domain.OccurrenceDecision) bool {
	if d.Rejected || q.Relation != "" && d.Relation != q.Relation || q.Narrative != "" && d.Narrative != q.Narrative {
		return false
	}
	return q.SubjectID == nil || d.SubjectID == *q.SubjectID || d.ObjectID != nil && *q.SubjectID == *d.ObjectID
}
func (c *ReviewCoverage) add(lines []domain.SceneLine, status string, checked []uuid.UUID) {
	c.Scenes++
	c.Lines += len(lines)
	c.Reviewed += len(checked)
	switch status {
	case "failed":
		c.Failed++
	case "verified":
		c.Verified++
	}
	seen := map[uuid.UUID]bool{}
	for _, key := range checked {
		seen[key] = true
	}
	for _, v := range lines {
		switch v.Type {
		case "action":
			if !seen[v.Key] {
				c.UncheckedActions++
			}
		case "heading":
		default:
			if v.BoundID == nil {
				c.UnboundSpeakers++
			}
		}
	}
}

func (b *ReviewBook) fact(pos ScenePosition, d domain.OccurrenceDecision, lines []domain.SceneLine) OccurrenceFact {
	fact := OccurrenceFact{Position: pos, Subject: b.Index.Entries[d.SubjectID], Relation: d.Relation, Polarity: d.Polarity, Narrative: d.Narrative}
	if d.ObjectID != nil {
		obj := b.Index.Entries[*d.ObjectID]
		fact.Object = &obj
	}
	for _, quote := range d.Quotes {
		for _, line := range lines {
			if line.Key == quote.LineKey {
				kind, id := "script_line", domain.StructureLineID(pos.StructureID, pos.SceneKey, line.Key)
				if line.Type == "heading" {
					kind, id = "scene", pos.SceneKey
				}
				fact.Evidence = append(fact.Evidence, LocatedQuote{Kind: kind, ID: id, Quote: quote, SourceStart: line.Start, SourceEnd: line.End, Type: line.Type})
				break
			}
		}
	}
	return fact
}

// Page walks the adopted episode order, then scene order and the author's
// persisted ordinal. Only timeline requests include labeled machine suggestions.
func (b *ReviewBook) Page(q OccurrenceQuery) (OccurrencePage, error) {
	if q.Limit == 0 {
		q.Limit = 12
	}
	if !q.valid() {
		return OccurrencePage{}, domain.ErrInvalidStructure
	}
	if q.SubjectID != nil {
		if _, ok := b.Index.Entries[*q.SubjectID]; !ok {
			return OccurrencePage{}, ErrNotFound
		}
	}
	start, err := q.start(b.Revision)
	if err != nil {
		return OccurrencePage{}, err
	}
	out := OccurrencePage{VersionID: b.VersionID, Revision: b.Revision, Items: []OccurrenceFact{}, Coverage: ReviewCoverage{Missing: []uuid.UUID{}}}
	if q.Queue {
		out.Subjects = b.Subjects
	}
	n := 0
	take := func() bool {
		n++
		if n > start && n-start <= q.Limit {
			return true
		}
		if n > start && n-start == q.Limit+1 {
			out.Next = q.cursor(b.Revision, n-1)
		}
		return false
	}
	confirmed, preview := storyTrack{}, storyTrack{}
	stop, foundStop, foundEpisode, foundScene := false, q.ThroughEpisode == nil, q.EpisodeID == nil, q.SceneKey == nil
	for _, ep := range b.Episodes {
		if stop {
			break
		}
		last := q.ThroughEpisode != nil && *q.ThroughEpisode == ep.Head.ID
		if last {
			stop = true
			foundStop = q.ThroughScene == nil
		}
		if q.EpisodeID != nil && ep.Head.ID != *q.EpisodeID {
			continue
		}
		foundEpisode = true
		out.Coverage.Episodes++
		out.EpisodeProgress = append(out.EpisodeProgress, EpisodeProgress{ID: ep.Head.ID, Number: ep.Head.SeqNo, Structured: ep.Structure != nil})
		progress := &out.EpisodeProgress[len(out.EpisodeProgress)-1]
		if ep.Structure == nil {
			out.Coverage.Missing = append(out.Coverage.Missing, ep.Head.ID)
			if q.Timeline {
				out.Items = append(out.Items, b.unstructured(ep, q, preview, take)...)
			}
			continue
		}
		progress.Unassigned = len(ep.Structure.Document.Unassigned)
		out.Coverage.Unassigned += progress.Unassigned
		var context domain.StoryContext
		if q.Timeline && q.SceneKey != nil {
			context = ep.storyContext(*q.SceneKey)
		}
		hasEpisode := false
		for _, scene := range ep.Structure.Document.Scenes {
			if last && foundStop && q.ThroughScene != nil {
				break
			}
			if last && q.ThroughScene != nil && *q.ThroughScene == scene.Key {
				foundStop = true
			}
			if q.SceneKey != nil && scene.Key != *q.SceneKey {
				continue
			}
			foundScene = true
			pos, d, _ := b.current(ep, scene)
			lines := domain.SceneLines(scene)
			before := out.Coverage
			out.Coverage.add(lines, pos.Status, d.Reviewed)
			progress.Scenes++
			progress.Verified += out.Coverage.Verified - before.Verified
			progress.Failed += out.Coverage.Failed - before.Failed
			if q.Queue {
				if take() {
					out.Queue = append(out.Queue, pos)
				}
				continue
			}
			matches, visible, voice, mention := false, false, false, false
			var ordered []storyEvent
			count := len(d.Facts)
			if q.Timeline {
				ordered = orderedStory(lines, d.Facts, b.Index.SuggestionsAfter(lines, d, domain.SceneLine{}, &context))
				count = len(ordered)
			}
			for ordinal := range count {
				var f domain.OccurrenceDecision
				automatic := false
				if q.Timeline {
					f, automatic = ordered[ordinal].fact, ordered[ordinal].automatic
				} else {
					f = d.Facts[ordinal]
				}
				var previous *StoryState
				if q.Timeline {
					previous = preview.advance(pos, f, b.Index, automatic)
					if !automatic {
						previous = confirmed.advance(pos, f, b.Index, false)
					}
				}
				if !q.match(f) {
					continue
				}
				if automatic {
					if take() {
						fact := b.fact(pos, f, lines)
						fact.Automatic = true
						fact.Previous = previous
						out.Items = append(out.Items, fact)
					}
					continue
				}
				matches = true
				if f.Polarity == "positive" {
					switch f.Relation {
					case "visible", "uses":
						// q.match already restricted usage to its actor or its object.
						visible = true
					case "voice":
						voice = true
					case "mentioned":
						mention = true
					}
				}
				if take() {
					fact := b.fact(pos, f, lines)
					fact.Previous = previous
					out.Items = append(out.Items, fact)
				}
			}
			if matches {
				out.SceneCount++
				hasEpisode = true
			}
			if visible {
				out.VisibleScenes++
			}
			if voice {
				out.VoiceScenes++
			}
			if mention {
				out.MentionScenes++
			}
		}
		if hasEpisode {
			out.EpisodeCount++
		}
	}
	if !foundStop || !foundEpisode || !foundScene {
		return OccurrencePage{}, ErrNotFound
	}
	if start > 0 && n <= start {
		return OccurrencePage{}, ErrConflict
	}
	c := &out.Coverage
	c.Complete = c.Scenes > 0 && c.Scenes == c.Verified && len(c.Missing) == 0 && c.Unassigned == 0
	return out, nil
}
