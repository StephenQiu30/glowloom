package evidence_test

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/trace/noop"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

// Measure the expensive relation, not wall-clock time on a shared CI worker.
type evidenceQueries struct {
	logger.Interface
	views int
}

func (q *evidenceQueries) Trace(_ context.Context, _ time.Time, statement func() (string, int64), _ error) {
	if sql, _ := statement(); strings.Contains(strings.ReplaceAll(sql, `"`, ""), "workspace.current_project_evidence") {
		q.views++
	}
}

func TestRunContextChecksFreshReceiptsOnEveryFrame(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_AGENT_BOUNDARY_DB_DSN")
	if dsn == "" {
		t.Skip("requires isolated Agent boundary PostgreSQL")
	}
	conn, err := db.Open(t.Context(), dsn, noop.NewTracerProvider())
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, conn.Close()) })
	queries := &evidenceQueries{Interface: logger.Discard}
	tx := conn.DB.WithContext(t.Context()).Session(&gorm.Session{Logger: queries}).Begin()
	require.NoError(t, tx.Error)
	defer func() { require.NoError(t, tx.Rollback().Error) }()
	actor, project := agentfixture.CreationProject(t, tx)
	s := domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project}
	scope, err := json.Marshal(s)
	require.NoError(t, err)
	session, first, next, submission := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	for i, run := range []uuid.UUID{first, next} {
		require.NoError(t, tx.Exec(`INSERT INTO agent_business.run_authorization
			(root_run_id,session_id,submission_id,request_id,content_hash,scope,budget_micros,created_at)
			VALUES (?,?,?,?,'test',?::jsonb,0,now() + ? * interval '1 second')`,
			run, session, submission, uuid.New(), string(scope), i).Error)
	}
	check := func(run uuid.UUID, want bool) {
		t.Helper()
		current, err := evidencepg.RunContextCurrent(tx, s.ActorID, s.OrgID, s.ScopeID, s.ProjectID, session, run)
		require.NoError(t, err)
		require.Equal(t, want, current)
	}
	check(next, true)
	require.Zero(t, queries.views)
	// A later frame may now depend on unavailable material. Never cache an
	// earlier "no evidence" result or trust a missing client receipt list.
	require.NoError(t, tx.Exec(`INSERT INTO agent_business.call_receipt
		(receipt_id,root_run_id,submission_id,task_id,call_id,checkpoint_id,attempt,contract_version,input_hash,kind,name,max_micros,status,result)
		VALUES (?,?,?,'delegated','read','checkpoint',1,'v1','test','tool',?,0,'completed','{"items":[{"kind":"brief","version":"gone"}]}')`,
		uuid.New(), next, submission, evidence.SearchTool).Error)
	check(first, true)
	require.Zero(t, queries.views)
	check(next, false)
	check(uuid.Nil, false)
	require.Equal(t, 2, queries.views)
	setResult := func(result string) {
		t.Helper()
		require.NoError(t, tx.Exec("UPDATE agent_business.call_receipt SET result = ?::jsonb WHERE root_run_id = ?", result, next).Error)
	}
	for _, malformed := range []string{`{}`, `{"items":null}`, `{"items":{}}`, `{"items":[null]}`, `{"items":[],"occurrence_revision":"gone"}`} {
		setResult(malformed)
		check(next, false)
	}
	setResult(`{"items":[]}`)
	check(next, true)
	var item string
	require.NoError(t, tx.Raw(`SELECT jsonb_build_object('kind',kind,'id',id,'part',part,'version',version)::text
		FROM workspace.current_project_evidence WHERE project_id = ? AND kind='brief' AND part=1`, project).Scan(&item).Error)
	require.NotEmpty(t, item)
	setResult(`{"items":[` + item + `,` + item + `]}`)
	check(next, true)
	setResult(`{"items":[` + item + `,null]}`)
	check(next, false)
	setResult(`{"items":[` + item + `]}`)
	require.NoError(t, tx.Exec("UPDATE workspace.project SET description = 'withdrawn source',revision=revision+1 WHERE id=?", project).Error)
	check(next, false)
	check(first, true)
}
