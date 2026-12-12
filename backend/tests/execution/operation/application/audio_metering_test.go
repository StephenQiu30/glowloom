package application_test

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

func TestAudioDurationRetainsBoundedJSONExponentExactly(t *testing.T) {
	for _, text := range []string{"6e1", "1e-19"} {
		value, err := application.ParseAudioDurationSeconds(json.RawMessage(text), 120)
		require.NoError(t, err)
		require.Equal(t, json.Number(text), value)
	}
	for _, text := range []string{"0", "null", `"60"`, "-1", "1e99999999999999999999", "1e513", "1e-513"} {
		_, err := application.ParseAudioDurationSeconds(json.RawMessage(text), 120)
		require.Error(t, err, text)
	}
}
