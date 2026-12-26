package agentbusiness_test

import (
	"net/http"
	"strconv"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

func TestConversationListToolsAcceptOmittedPaging(t *testing.T) {
	_, _, router, _, grant := realCanvasBoundary(t, nil)
	for _, tc := range []struct {
		name, tool string
		params     map[string]any
	}{
		{"script-default", "script_sources", map[string]any{}},
		{"media-default", "media_list", map[string]any{}},
		{"media-filter", "media_list", map[string]any{"kind": "image", "limit": 1}},
		{"subject-default", "subject_list", map[string]any{}},
		{"subject-filter", "subject_list", map[string]any{"page": 2, "page_size": 3, "query": "纸风车"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			status, r, msg := businessToolRequest(t, router, grant, tc.tool, tc.name, tc.params)
			require.Equal(t, http.StatusOK, status, msg)
			require.Equal(t, domain.CallStatusCompleted, r.Status)
			require.Zero(t, r.CostMicros)
			status, replay, msg := businessToolRequest(t, router, grant, tc.tool, tc.name, tc.params)
			require.Equal(t, http.StatusOK, status, msg)
			require.Equal(t, r.ReceiptID, replay.ReceiptID)
		})
	}
	for _, tc := range []struct {
		tool, field string
		value       int
	}{
		{"script_sources", "limit", 0},
		{"media_list", "limit", 0},
		{"media_list", "limit", 101},
		{"subject_list", "page", 0},
		{"subject_list", "page_size", 101},
	} {
		callID := tc.tool + "-" + tc.field + "-" + strconv.Itoa(tc.value)
		status, _, msg := businessToolRequest(t, router, grant, tc.tool, callID, map[string]any{tc.field: tc.value})
		require.Equal(t, http.StatusUnprocessableEntity, status, msg)
	}
}
