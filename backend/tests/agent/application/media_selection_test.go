package application_test

import (
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

func TestConversationSelectionDoesNotSubstituteMediaOrSubject(t *testing.T) {
	a, b, subject, other := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	inputs := application.MediaSelections{
		{SourceID: a.String(), SourceVersion: "3", MediaKind: "image"},
		{SourceID: b.String(), SourceVersion: "7", MediaKind: "image", BindingID: subject.String()},
	}
	v, err := inputs.Resolve(b, &subject)
	require.NoError(t, err)
	require.EqualValues(t, 7, v)
	v, err = inputs.Resolve(a, nil)
	require.NoError(t, err)
	require.EqualValues(t, 3, v)
	for _, wrong := range []*uuid.UUID{nil, &other} {
		_, err = inputs.Resolve(b, wrong)
		require.ErrorIs(t, err, domain.ErrNotFound)
	}
	_, err = inputs.Resolve(other, nil)
	require.ErrorIs(t, err, domain.ErrNotFound)
	for _, rev := range []string{"0", "5", "03", "-2", "v3"} {
		_, err = append(inputs, prompt.SourceMedia{SourceID: a.String(), SourceVersion: rev, MediaKind: "image"}).Resolve(a, nil)
		require.ErrorIs(t, err, domain.ErrConflict)
	}
}
