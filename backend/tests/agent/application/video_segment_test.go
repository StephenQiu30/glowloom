package application_test

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

func TestSegmentBindsExactlyOneAuthorizedVideo(t *testing.T) {
	id := uuid.New()
	pins := application.MediaSelections{{SourceID: id.String(), SourceVersion: "1", MediaKind: "video"}}
	fields := map[string]any{"asset_id": id.String(), "revision": 1, "episode": 2, "start_ms": 0, "end_ms": 5000}
	manifest := map[string]any{"studio_context": map[string]any{"source_segment": fields}}
	selected, err := application.PinVideoSegment(manifest, pins, 3)
	require.NoError(t, err)
	require.Equal(t, id, selected.AssetID)
	encoded, err := json.Marshal(map[string]any{"source_segment": selected})
	require.NoError(t, err)
	saved, err := application.SelectedVideoSegment(encoded)
	require.NoError(t, err)
	require.Equal(t, selected, saved)
	_, err = application.PinVideoSegment(manifest, pins, 2)
	require.ErrorIs(t, err, domain.ErrInvalid)
	for _, set := range []application.MediaSelections{nil, {pins[0], pins[0]}, {{SourceID: id.String(), SourceVersion: "1", MediaKind: "image"}}, {{SourceID: id.String(), SourceVersion: "1", MediaKind: "video", BindingID: uuid.NewString()}}, {{SourceID: id.String(), SourceVersion: "2", MediaKind: "video"}}} {
		_, err := application.PinVideoSegment(manifest, set, 3)
		require.Error(t, err)
	}
	for _, key := range []string{"creation_flow", "canvas_selection", "shot_production", "project_evidence", "creative_brief_id"} {
		manifest[key] = true
		_, err = application.PinVideoSegment(manifest, pins, 3)
		require.ErrorIs(t, err, domain.ErrInvalid)
		delete(manifest, key)
	}
	for k, v := range map[string]any{"start_ms": nil, "revision": 0, "end_ms": 300001, "episode": 1.5, "inspect_audio": true} {
		old, exists := fields[k]
		fields[k] = v
		_, err = application.PinVideoSegment(manifest, pins, 3)
		require.ErrorIs(t, err, domain.ErrInvalid)
		if exists {
			fields[k] = old
		} else {
			delete(fields, k)
		}
	}
}
