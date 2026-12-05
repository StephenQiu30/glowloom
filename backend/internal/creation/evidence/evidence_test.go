package evidence

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestLexicalOnlyQueryNeverRequestsProjectEmbedding(t *testing.T) {
	query, err := (Query{Text: "林晚是否看见戒指刻字"}).Normalize()
	require.NoError(t, err)
	require.True(t, query.AllowsEmbedding())

	query.LexicalOnly = true
	require.False(t, query.AllowsEmbedding())
}
