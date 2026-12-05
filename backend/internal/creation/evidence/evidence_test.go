package evidence

import (
	"testing"

	"github.com/google/uuid"

	"github.com/stretchr/testify/require"
)

func TestOnlyEligibleSourcesMayUseProjectEmbedding(t *testing.T) {
	query, err := (Query{Text: "林晚是否看见戒指刻字"}).Normalize()
	require.NoError(t, err)
	require.True(t, query.AllowsEmbedding())

	query.EpisodeID = new(uuid.New())
	require.False(t, query.AllowsEmbedding())
}
