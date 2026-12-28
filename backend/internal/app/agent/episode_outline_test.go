package agent

import (
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

func TestEpisodeSceneSourceOrder(t *testing.T) {
	text := []rune("序\n第一场 站台\n🚂阿禾递票。\n第二场 车厢\n阿禾收票。")
	version := uuid.New()
	spans := []script.SourceSpan{{SourceID: uuid.New(), LineageID: uuid.New(), End: len(text)}}
	scenes, err := episodeOutline(version, text, 2, len(text), spans, nil)
	require.NoError(t, err)
	require.Len(t, scenes, 2)
	require.Equal(t, "第一场 站台", scenes[0].Title)
	require.Equal(t, "第二场 车厢", scenes[1].Title)
	require.Equal(t, 2, scenes[0].Source.Start)
	require.Equal(t, "第二场 车厢\n阿禾收票。", string(text[scenes[1].Source.Start:scenes[1].Source.End]))
	require.Equal(t, scenes[0].Source.End, scenes[1].Source.Start)
}

func TestConfirmedSceneSpanningTwoSources(t *testing.T) {
	text := []rune("第一场 站台\n上车。\n\n车门关上。")
	split := len([]rune("第一场 站台\n上车。"))
	spans := []script.SourceSpan{{SourceID: uuid.New(), LineageID: uuid.New(), End: split}, {SourceID: uuid.New(), LineageID: uuid.New(), Start: split + 2, End: len(text)}}
	scenes, err := episodeOutline(uuid.New(), text, 0, len(text), spans, []script.StructureScene{{Heading: "站台", Start: 0, End: len(text)}})
	require.NoError(t, err)
	require.Len(t, scenes, 1)
	require.True(t, scenes[0].Source.VersionSpan)
	require.Equal(t, spans[0].SourceID, scenes[0].Source.SourceID)
	require.Equal(t, len(text), scenes[0].Source.End)
}

func TestEpisodeMarkdownScenesKeepSourceOffsets(t *testing.T) {
	text := []rune("## Episode 7\n\n### INT. TRAIN – DAY\n🚂\n**EXT. STATION**\n雨\n### I/E. CAR\n车门关上。")
	scenes, err := episodeOutline(uuid.New(), text, 0, len(text), []script.SourceSpan{{SourceID: uuid.New(), LineageID: uuid.New(), End: len(text)}}, nil)
	require.NoError(t, err)
	require.Len(t, scenes, 3)
	require.Equal(t, "INT. TRAIN – DAY", scenes[0].Title)
	require.Equal(t, "**EXT. STATION**\n雨\n", string(text[scenes[1].Source.Start:scenes[1].Source.End]))
	require.Equal(t, "I/E. CAR", scenes[2].Title)
	require.Equal(t, 0, scenes[0].Source.Start)
	require.Equal(t, len(text), scenes[2].Source.End)
}
