package application

import (
	"cmp"
	"slices"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

// StoryState links a change to its earlier source without copying a transcript.
type StoryState struct {
	EpisodeNo   int                 `json:"episode_no"`
	SceneNo     int                 `json:"scene_no"`
	SceneKey    uuid.UUID           `json:"scene_key"`
	StructureID uuid.UUID           `json:"structure_id"`
	Subject     domain.SceneSubject `json:"subject"`
	Relation    string              `json:"relation"`
	Polarity    string              `json:"polarity"`
	Automatic   bool                `json:"automatic,omitempty"`
}
type storySlot struct {
	kind        string
	left, right uuid.UUID
}
type storyTrack map[storySlot]StoryState

// Timelines are rebuilt for the authorized revision. A prediction cannot
// replace a decision in the confirmed path. Dreams and plans never advance it.
func (track storyTrack) advance(pos ScenePosition, f domain.OccurrenceDecision, idx domain.SubjectIndex, automatic bool) *StoryState {
	if f.Rejected || f.Narrative != "present" || f.ObjectID == nil {
		return nil
	}
	key := storySlot{f.Relation, f.SubjectID, *f.ObjectID}
	switch f.Relation {
	case "holds", "hands_over":
		key.kind = "custody"
		key.left = uuid.Nil
	case "allies", "opposes", "betrays", "spouse", "siblings":
		if f.Relation != "spouse" && f.Relation != "siblings" {
			key.kind = "alignment"
		}
		if key.left.String() > key.right.String() {
			key.left, key.right = key.right, key.left
		}
	case "shield_motive", "revenge_motive":
		key.kind = "motive"
	case "impersonates", "identity_reveal":
		key.kind = "identity"
	case "parent_of", "learns", "protects", "deceives":
	default:
		return nil
	}
	prev, ok := track[key]
	if key.kind == "custody" && ok && prev.Subject.ID != f.SubjectID && (f.Polarity == "negative" || f.Relation == "hands_over") {
		return nil
	}
	track[key] = StoryState{EpisodeNo: pos.EpisodeNo, SceneNo: pos.SceneNo, SceneKey: pos.SceneKey, StructureID: pos.StructureID, Subject: idx.Entries[f.SubjectID], Relation: f.Relation, Polarity: f.Polarity, Automatic: automatic}
	if !ok {
		return nil
	}
	return &prev
}

// StoryLine points to a single complete line within an authorized passage.
type StoryLine struct {
	Line domain.SceneLine
	Part int
}

// A single-scene lookup and a full timeline must start in the same frame.
func (ep ReviewEpisode) storyContext(key uuid.UUID) domain.StoryContext {
	var context domain.StoryContext
	for _, scene := range ep.Structure.Document.Scenes {
		if scene.Key == key {
			break
		}
		for _, line := range domain.SceneLines(scene) {
			context.Advance(line)
		}
	}
	return context
}

func (b *ReviewBook) unstructured(ep ReviewEpisode, q OccurrenceQuery, track storyTrack, take func() bool) []OccurrenceFact {
	var items []OccurrenceFact
	var context domain.StoryContext
	var recent [3]StoryLine
	for _, source := range ep.Raw {
		line := source.Line
		if line.Type == "heading" {
			context.Advance(line)
			recent = [3]StoryLine{}
			continue
		}
		// Retain both dialogue turns so each quote resolves to its own passage.
		recent = [3]StoryLine{source, recent[0], recent[1]}
		for _, f := range b.Index.SuggestionsAfter([]domain.SceneLine{line}, domain.SceneDecision{}, recent[1].Line, &context) {
			pos := ScenePosition{EpisodeID: ep.Head.ID, EpisodeNo: ep.Head.SeqNo, Title: ep.Head.Title, VersionNo: ep.Head.Revision, Status: "unstructured"}
			fact := b.fact(pos, f, []domain.SceneLine{line, recent[1].Line, recent[2].Line})
			if len(fact.Evidence) != len(f.Quotes) {
				continue
			}
			prev := track.advance(pos, f, b.Index, true)
			if !q.match(f) || !take() {
				continue
			}
			fact.Automatic = true
			fact.Previous = prev
			for i := range fact.Evidence {
				proof := &fact.Evidence[i]
				proof.Kind = "episode_passage"
				proof.ID = ep.Head.ID
				for _, origin := range recent {
					if proof.Quote.LineKey == origin.Line.Key {
						proof.Part = origin.Part
						break
					}
				}
			}
			items = append(items, fact)
		}
	}
	return items
}

// Review order is not story order. Keep the persisted order only as a tie
// breaker when the author marked two relations on the very same excerpt.
type storyEvent struct {
	fact         domain.OccurrenceDecision
	automatic    bool
	line, offset int
}

func orderedStory(lines []domain.SceneLine, decided, proposed []domain.OccurrenceDecision) []storyEvent {
	order := make(map[uuid.UUID]int, len(lines))
	for i, l := range lines {
		order[l.Key] = i
	}
	events := make([]storyEvent, 0, len(decided)+len(proposed))
	for group, facts := range [][]domain.OccurrenceDecision{decided, proposed} {
		for _, f := range facts {
			if f.Rejected || len(f.Quotes) == 0 {
				continue
			}
			// The first quote is the event. A secondary pronoun antecedent
			// can precede other events and must not backdate the decision.
			first := f.Quotes[0]
			events = append(events, storyEvent{f, group == 1, order[first.LineKey], first.Start})
		}
	}
	slices.SortStableFunc(events, func(a, b storyEvent) int {
		return cmp.Or(cmp.Compare(a.line, b.line), cmp.Compare(a.offset, b.offset))
	})
	return events
}
