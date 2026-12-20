package application_test

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

func TestFlowSourceFreezesOneCanvasVersion(t *testing.T) {
	id := uuid.New()
	scope := domain.Scope{CanvasID: &id}
	source := fmt.Sprintf(`{"canvas_id":%q,"revision":"15","commit_seq":"19"}`, id.String())
	raw := json.RawMessage(`{"source":` + source + `,"nodes":[{"id":"opening"}]}`)
	ref := map[string]any{"canvas_id": id.String(), "revision": "15", "commit_seq": "19", "node_ids": []string{uuid.NewString()}}
	manifest := map[string]any{"canvas_references": ref}
	pin, err := application.ReadFlowSource(raw, manifest, scope)
	require.NoError(t, err)
	require.Equal(t, &application.FlowSource{CanvasID: id, Revision: 15, CommitSeq: 19}, pin)
	ref["commit_seq"] = "20"
	_, err = application.ReadFlowSource(raw, manifest, scope)
	require.ErrorIs(t, err, domain.ErrInvalid)
	for _, key := range []string{"domain_package", "pipeline_id", "shot_production", "workflow", "approval_batch_id", "requires_approval", "script_episode", "canvas_selection", "creative_brief_id", "skill_names", "builtin_skills"} {
		_, err = application.ReadFlowSource(raw, map[string]any{key: nil}, scope)
		require.ErrorIs(t, err, domain.ErrInvalid, key)
	}
	for _, bad := range []string{"null", "{}", `{"nodes":[{}]}`, `{"source":` + source + `,"nodes":[]}`, `{"source":` + source + `,"nodes":[{},{},{},{},{},{},{}]}`, `{"source":` + source + `,"nodes":[{}],"tools":["charge"]}`} {
		_, err = application.ReadFlowSource(json.RawMessage(bad), nil, scope)
		require.ErrorIs(t, err, domain.ErrInvalid, bad)
	}
	other := uuid.New()
	for _, candidate := range []domain.Scope{{}, {CanvasID: &other}} {
		_, err = application.ReadFlowSource(raw, nil, candidate)
		require.ErrorIs(t, err, domain.ErrInvalid)
	}
}
