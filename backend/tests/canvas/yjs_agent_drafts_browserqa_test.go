//go:build browserqa

package canvas_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	agentdomain "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/yjsruntime"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

func browserAgentDrafts(t *testing.T, database *gorm.DB, runtime *yjsruntime.Client, actor identity.Principal, project, canvasID uuid.UUID) func(context.Context) error {
	t.Helper()
	parsed, err := url.Parse(os.Getenv("GLOWLOOM_TEST_CANVAS_DB_DSN"))
	require.NoError(t, err)
	require.Equal(t, "127.0.0.1", parsed.Hostname())
	require.True(t, strings.HasSuffix(parsed.Path, "_test"))
	boundary := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, parsed), nil).WithCanvasRuntime(runtime)
	session, original := uuid.New(), uuid.New()
	scope := agentdomain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project, CanvasID: &canvasID}
	write := func(ctx context.Context, run uuid.UUID, text, want string) error {
		submission := uuid.New()
		err := boundary.Store.AdmitRun(ctx, agentdomain.Admission{
			Scope: scope, RootRunID: run, SessionID: session, SubmissionID: submission, RequestID: uuid.New(),
			ContentHash: agentdomain.Hash([]byte("isolated browser drafts")), BudgetMicros: 100,
		})
		if err != nil {
			return err
		}
		grant, err := boundary.Store.RegisterGrant(ctx, agentdomain.GrantRequest{
			RootRunID: run, SubmissionID: submission, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute),
		})
		if err != nil {
			return err
		}
		operation := uuid.New()
		input, err := json.Marshal(map[string]any{"operation_id": operation, "source_run_id": original, "cards": []map[string]string{
			{"kind": "script", "title": "第一集第一场", "text": text},
			{"kind": "character", "title": "阿渡", "text": "第一集第一场。阿渡拿着铜铃。"},
			{"kind": "scene", "title": "书房", "text": "夜晚，铜铃留在桌面。"},
			{"kind": "prop", "title": "铜铃", "text": "第一集第一场，铜铃归属待核对。"},
			{"kind": "shot", "title": "第一镜", "text": "近景。阿渡把铜铃放在桌上。"},
		}})
		if err != nil {
			return err
		}
		receipt, err := boundary.AtomicTool(ctx, "canvas_append_drafts", agentdomain.CallInput{
			Grant: grant, Input: input, Call: agentdomain.CallIdentity{
				TaskID: run.String(), CallID: operation.String(), CheckpointID: submission.String(),
				Attempt: 1, ContractVersion: "v1", InputHash: agentdomain.Hash(input),
			},
		})
		if err != nil {
			return err
		}
		var result struct{ Status string }
		if err := json.Unmarshal(receipt.Result, &result); err != nil {
			return err
		}
		if result.Status != want {
			return fmt.Errorf("expected %s draft receipt, got %s", want, result.Status)
		}
		return nil
	}
	require.NoError(t, write(t.Context(), original, "第一集第一场。阿渡把铜铃留在书房。", "written"))
	return func(ctx context.Context) error {
		return write(ctx, uuid.New(), "重试产生的替换内容。", "reused")
	}
}
