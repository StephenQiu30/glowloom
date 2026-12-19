package application_test

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

func TestApprovedOperationOrderRequiresMatchingBoundMembers(t *testing.T) {
	t.Parallel()
	first, second, batch := uuid.New(), uuid.New(), uuid.New()
	raw := func(v any) []byte {
		b, err := json.Marshal(v)
		require.NoError(t, err)
		return b
	}
	type confirmedBatchItem struct {
		OperationID   uuid.UUID `json:"operation_id"`
		ReservationID uuid.UUID `json:"reservation_id"`
	}
	candidate := raw(map[string]any{"kind": "operation_batch", "batch_id": batch, "items": []map[string]uuid.UUID{{"operation_id": first}, {"operation_id": second}}})
	confirmation := raw(map[string]any{"batch_id": batch, "confirmed_count": 2, "items": []confirmedBatchItem{{second, second}, {first, first}}})
	require.Equal(t, []uuid.UUID{first, second}, application.ApprovedOperationOrder(candidate, confirmation, []uuid.UUID{second, first}))
	for _, ids := range [][]uuid.UUID{nil, {first}, {second, second}, {first, uuid.New()}} {
		require.Empty(t, application.ApprovedOperationOrder(candidate, confirmation, ids))
	}
	confirmation = raw(map[string]any{"batch_id": batch, "confirmed_count": 2, "items": []confirmedBatchItem{{second, first}, {first, second}}})
	require.Empty(t, application.ApprovedOperationOrder(candidate, confirmation, []uuid.UUID{first, second}))
	candidate, confirmation = raw(map[string]any{"operation_id": first}), raw(confirmedBatchItem{first, first})
	require.Equal(t, []uuid.UUID{first}, application.ApprovedOperationOrder(candidate, confirmation, []uuid.UUID{first}))
	candidate = nil
	require.Empty(t, application.ApprovedOperationOrder(candidate, confirmation, []uuid.UUID{first}))
}

func TestOriginalImageDoesNotRenumberFailedOrHiddenOutputs(t *testing.T) {
	t.Parallel()
	asset := uuid.New()
	output := operation.TaskOutput{ID: uuid.New(), Kind: "image", Sequence: 1, ModerationStatus: "passed", MediaAssetID: &asset}
	hidden := operation.TaskOutput{ID: uuid.New(), Kind: "image", Sequence: 0, ModerationStatus: "pending"}
	task := operation.TaskDetail{TaskSummary: operation.TaskSummary{ID: uuid.New()}, OutputCount: 2, Outputs: []operation.TaskOutput{output, hidden}}
	ref := application.OriginalImage(task, 2, 1)
	require.NotNil(t, ref)
	require.Equal(t, asset, ref.MediaAssetID)
	require.Equal(t, output.ID, ref.OutputID)
	require.EqualValues(t, 1, ref.Sequence)
	for _, n := range []int{0, 1, 3} {
		require.Nil(t, application.OriginalImage(task, n, n-1))
	}
	task.Outputs = []operation.TaskOutput{output, output}
	require.Nil(t, application.OriginalImage(task, 2, 1))
	output.Sequence = 0
	task.OutputCount, task.Outputs = 1, []operation.TaskOutput{output}
	ref = application.OriginalImage(task, 2, 0)
	require.NotNil(t, ref)
	require.Equal(t, task.ID, ref.OperationID)
	require.Zero(t, ref.Sequence)
	task.Outputs[0].ModerationStatus = "unavailable"
	require.Nil(t, application.OriginalImage(task, 2, 0))
}
