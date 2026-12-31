package script_test

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

func TestLineSpeakerBindingPreservesCueAndPinnedVersion(t *testing.T) {
	body := "### INT. HALL\n**ALICE (ON TERMINAL)**\n\nHello.\nShe hangs up."
	ep := domain.Episode{ID: uuid.New(), End: len([]rune(body))}
	lines, err := domain.EpisodeLines(ep, body)
	require.NoError(t, err)
	require.Len(t, lines, 3)
	id, version := uuid.New(), uuid.New()
	choices := make([]domain.LineChoice, len(lines))
	for i, line := range lines {
		choices[i] = domain.LineChoice{Key: line.Key, Type: line.Suggested}
	}
	raw := []byte(`{"speaker_binding":{"character_id":"` + id.String() + `","version_id":"` + version.String() + `"}}`)
	require.NoError(t, json.Unmarshal(raw, &choices[1]))
	doc, err := domain.ClassifyEpisode(ep, lines, choices)
	require.NoError(t, err)
	item := doc.Scenes[0].Items[0]
	require.Equal(t, &id, item.CharacterID)
	require.Equal(t, &version, item.CharacterVersionID)
	require.Equal(t, "ALICE (ON TERMINAL)", item.Speaker)
	require.Equal(t, "Hello.", item.Content)
	require.Equal(t, domain.DialogueKindVoiceover, item.Kind)
	require.True(t, domain.RestoreLineChoices(ep, lines, doc))
	outstanding := domain.LineChoice{Key: lines[1].Key, Type: "voiceover"}
	choices[1] = outstanding
	same, err := domain.ClassifyEpisode(ep, lines, choices)
	require.NoError(t, err)
	require.Equal(t, doc, same)
	doc.Scenes[0].Items[0].Content = "Manual change"
	require.False(t, domain.RestoreLineChoices(ep, lines, doc))
}

func TestSpeakingAloneDoesNotSuggestVisibility(t *testing.T) {
	id := uuid.New()
	idx, err := domain.IndexSubjects([]domain.SceneSubject{{ID: id, VersionID: uuid.New(), Kind: "character", Name: "Alice"}})
	require.NoError(t, err)
	for _, kind := range []string{"dialogue", "voiceover", "inner"} {
		suggestions := idx.Suggestions([]domain.SceneLine{{Key: uuid.New(), Type: kind, Speaker: "ALICE", BoundID: &id, Text: "Hello."}}, domain.SceneDecision{})
		require.Len(t, suggestions, 1)
		require.Equal(t, "voice", suggestions[0].Relation)
	}
}

func TestTimeCardNeverConsumesFollowingActionAsSpeech(t *testing.T) {
	for _, cue := range []string{"**MOMENTS LATER**", "LATER", "**A FEW MINUTES LATER**", "**稍后**"} {
		body := cue + "\n\nJamie shows her sister a picture: a starlit sky.\n**TERMINAL (V.O.)**\n\nConnection failed."
		ep := domain.Episode{ID: uuid.New(), End: len([]rune(body))}
		lines, err := domain.EpisodeLines(ep, body)
		require.NoError(t, err)
		require.Len(t, lines, 3, cue)
		require.Equal(t, "action", lines[0].Suggested)
		require.Equal(t, "action", lines[1].Suggested)
		require.Equal(t, "voiceover", lines[2].Suggested)
		require.Equal(t, cue, lines[0].Text)
	}
}

func TestLineSpeakerRequiresAnExplicitChoice(t *testing.T) {
	first := domain.SceneSubject{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Alice Stone"}
	other := domain.SceneSubject{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Alice North"}
	idx, err := domain.IndexSubjects([]domain.SceneSubject{first, other})
	require.NoError(t, err)
	body := "**ALICE**\nHello."
	ep := domain.Episode{ID: uuid.New(), End: len([]rune(body))}
	lines, err := domain.EpisodeLines(ep, body)
	require.NoError(t, err)
	idx.SuggestSpeakers(lines)
	require.Nil(t, lines[0].SpeakerCandidateID)
	require.Nil(t, lines[0].SpeakerBinding)
	pin := &domain.SpeakerBinding{CharacterID: first.ID, VersionID: first.VersionID}
	for _, bad := range []domain.LineChoice{
		{Type: "heading", SpeakerBinding: pin}, {Type: "action", SpeakerBinding: pin},
		{Type: "dialogue", ClearSpeaker: true}, {Type: "dialogue", SpeakerBinding: &domain.SpeakerBinding{CharacterID: first.ID}},
		{Type: "inner", SpeakerBinding: &domain.SpeakerBinding{VersionID: first.VersionID}},
	} {
		bad.Key = lines[0].Key
		_, err = domain.ClassifyEpisode(ep, lines, []domain.LineChoice{bad})
		require.ErrorIs(t, err, domain.ErrInvalidStructure)
	}
	lines[0].SpeakerBinding = pin
	_, err = domain.ClassifyEpisode(ep, lines, []domain.LineChoice{{Type: "action", Key: lines[0].Key}})
	require.ErrorIs(t, err, domain.ErrInvalidStructure)
	_, err = domain.ClassifyEpisode(ep, lines, []domain.LineChoice{{Type: "dialogue", Key: lines[0].Key, SpeakerBinding: pin, ClearSpeaker: true}})
	require.ErrorIs(t, err, domain.ErrInvalidStructure)
}

func TestCachedTimeCardRespectsPreviousReview(t *testing.T) {
	body := "**MOMENTS LATER**\n\nJamie holds her phone."
	ep := domain.Episode{ID: uuid.New(), End: len([]rune(body))}
	old := []domain.SourceLine{{Key: uuid.New(), Text: body, Start: 0, End: ep.End, Suggested: "dialogue"}}
	require.True(t, domain.HasJoinedTimeCard(old))
	next, err := domain.EpisodeLines(ep, body)
	require.NoError(t, err)
	require.False(t, domain.HasJoinedTimeCard(next))
	prev, err := domain.ClassifyEpisode(ep, old, []domain.LineChoice{{Key: old[0].Key, Type: "dialogue"}})
	require.NoError(t, err)
	require.True(t, domain.RestoreLineChoices(ep, old, prev))
	require.False(t, domain.RestoreLineChoices(ep, next, prev))
}
