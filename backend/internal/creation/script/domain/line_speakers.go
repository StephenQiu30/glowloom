package domain

import "github.com/google/uuid"

// SpeakerBinding identifies the exact character version the author reviewed.
// It establishes who speaks, not their presence on camera.
type SpeakerBinding struct {
	CharacterID uuid.UUID `json:"character_id"`
	VersionID   uuid.UUID `json:"version_id"`
}

// SuggestSpeakers uses the same cue rules as scene review. A candidate is
// presentation data only. The classifier never adopts it implicitly.
func (idx SubjectIndex) SuggestSpeakers(lines []SourceLine) {
	for i := range lines {
		line := &lines[i]
		line.Speaker, line.SpeakerCandidateID = "", nil
		if line.Suggested != "dialogue" && line.Suggested != "voiceover" && line.Suggested != "inner" {
			continue
		}
		cue, _, ok := splitSpeech(line.Text)
		if !ok {
			continue
		}
		line.Speaker = cue
		_, ids, _ := idx.speakerCandidates(cue)
		if len(ids) == 1 && idx.Entries[ids[0]].Kind == "character" {
			id := ids[0]
			line.SpeakerCandidateID = &id
		}
	}
}

// An omitted choice (including one sent by an older client) must preserve
// an existing pin. Only an explicit unbind can remove it.
func (choice LineChoice) speaker(previous *SpeakerBinding) (*SpeakerBinding, error) {
	if choice.ClearSpeaker {
		if previous == nil || choice.SpeakerBinding != nil {
			return nil, ErrInvalidStructure
		}
		return nil, nil
	}
	next := choice.SpeakerBinding
	if next == nil {
		next = previous
	}
	if next != nil && (next.CharacterID == uuid.Nil || next.VersionID == uuid.Nil ||
		(choice.Type != "dialogue" && choice.Type != "voiceover" && choice.Type != "inner")) {
		return nil, ErrInvalidStructure
	}
	return next, nil
}
