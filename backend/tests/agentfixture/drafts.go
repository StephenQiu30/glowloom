package agentfixture

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
)

// DraftSet identifies the actual ordered nodes returned by the canvas host.
type DraftSet struct {
	Nodes []struct {
		ID     uuid.UUID `json:"node_id"`
		ShotID uuid.UUID `json:"shot_id"`
	} `json:"nodes"`
	Revision int64 `json:"content_revision,string"`
	Commit   int64 `json:"commit_seq,string"`
}

// WriteShots writes eight distinct shot drafts through the real canvas command.
func WriteShots(t *testing.T, b *agentwire.Boundary, scope domain.Scope) (DraftSet, []map[string]string) {
	t.Helper()
	start := domain.Admission{Scope: scope, RootRunID: uuid.New(), SessionID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(), BudgetMicros: 10000000, ContentHash: domain.Hash([]byte("shot drafts"))}
	require.NoError(t, b.Store.AdmitRun(t.Context(), start))
	writer, err := b.Store.RegisterGrant(t.Context(), domain.GrantRequest{RootRunID: start.RootRunID, SubmissionID: start.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	var cards []map[string]string
	for i := 1; i <= 8; i++ {
		cards = append(cards, map[string]string{"kind": "shot", "title": fmt.Sprintf("车站 %d", i), "text": fmt.Sprintf("旅客从第 %d 号门离开。", i)})
	}
	raw, err := json.Marshal(map[string]any{"source_run_id": writer.RootRunID, "operation_id": uuid.New(), "cards": cards})
	require.NoError(t, err)
	written, err := b.AtomicTool(t.Context(), "canvas_append_drafts", domain.CallInput{Grant: writer, Input: raw, Call: domain.CallIdentity{TaskID: "write", CallID: "shots", CheckpointID: "original", Attempt: 1, ContractVersion: "v1", InputHash: domain.Hash(raw)}})
	require.NoError(t, err)
	var result DraftSet
	require.NoError(t, json.Unmarshal(written.Result, &result))
	require.Len(t, result.Nodes, 8)

	return result, cards
}
