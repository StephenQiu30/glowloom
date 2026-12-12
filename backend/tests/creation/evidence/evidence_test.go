package evidence_test

import (
	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"

	"github.com/stretchr/testify/require"
)

func TestOnlyEligibleSourcesMayUseProjectEmbedding(t *testing.T) {
	query, err := (evidence.Query{Text: "林晚是否看见戒指刻字"}).Normalize()
	require.NoError(t, err)
	require.True(t, query.AllowsEmbedding())

	textQuery, err := (evidence.Query{Text: "跨集交接", Kinds: []string{"project_text", "episode_passage"}}).Normalize()
	require.NoError(t, err)
	require.True(t, textQuery.AllowsEmbedding())

	episodeOnly, err := (evidence.Query{Text: "第一集梗概", Kinds: []string{"episode"}}).Normalize()
	require.NoError(t, err)
	require.False(t, episodeOnly.AllowsEmbedding())

	query.EpisodeID = new(uuid.New())
	require.False(t, query.AllowsEmbedding())
}
