package agentbusiness_test

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"

	agentpg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	gatewayapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

const creditMicros int64 = 100000

// These fixtures execute the actual new ledger's publish, grant, admission and
// settlement contracts. Only identity access and supplier output are controlled.
type costGateway struct {
	db    *gorm.DB
	store *gatewaypg.Store
	model gateway.Model
	scope domain.Scope
	run   uuid.UUID
}

func fundedCostFixture(t *testing.T) (*gorm.DB, *agentpg.Store, domain.Admission, domain.Grant, *costGateway) {
	t.Helper()
	s, a, g := fixture(t, 100*creditMicros)
	db, err := gorm.Open(postgres.Open(os.Getenv("GLOWLOOM_TEST_AGENT_BUSINESS_DB_DSN")), &gorm.Config{})
	require.NoError(t, err)
	conn, err := db.DB()
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, conn.Close()) })
	require.NoError(t, db.Exec(`INSERT INTO workspace.organization(id,name) VALUES(?,'cost ledger fixture')`, a.Scope.OrgID).Error)
	require.NoError(t, db.Exec(`INSERT INTO identity."user"(id,org_id,login_name,display_name,role,password_hash,must_change_password) VALUES(?,?,?,'cost ledger','producer','synthetic',false)`, a.Scope.ActorID, a.Scope.OrgID, a.Scope.ActorID.String()).Error)
	require.NoError(t, db.Exec(`INSERT INTO workspace.creation_scope(id,kind,owner_user_id,physical_scope_id) VALUES(?,'personal',?,?)`, a.Scope.ScopeID, a.Scope.ActorID, a.Scope.OrgID).Error)
	require.NoError(t, db.Exec(`INSERT INTO workspace.project(id,org_id,owner_scope_id,name,aspect_ratio,style_type) VALUES(?,?,?,'cost ledger','16:9','realistic')`, a.Scope.ProjectID, a.Scope.OrgID, a.Scope.ScopeID).Error)
	return db, s, a, g, newCostGateway(t, db, a.Scope, a.RootRunID)
}
func newCostGateway(t *testing.T, db *gorm.DB, scope domain.Scope, run uuid.UUID) *costGateway {
	t.Helper()
	store, model := agentfixture.FundTextModel(t, db, scope, run)
	return &costGateway{db: db, store: store, model: model, scope: scope, run: run}
}
func (f *costGateway) admit(t *testing.T, id uuid.UUID, maximum int64) gatewayapp.Dispatch {
	t.Helper()
	raw, err := json.Marshal(map[string]any{"model": f.model.Name, "messages": []map[string]string{{"role": "user", "content": "original"}}, "max_tokens": maximum})
	require.NoError(t, err)
	call, err := gatewayapp.Prepare(f.model, f.scope.ActorID, f.scope.ScopeID, f.scope.ProjectID, f.run, id.String(), "agent", raw)
	require.NoError(t, err)
	call.ID = id
	dispatch, err := f.store.Admit(t.Context(), call)
	require.NoError(t, err)
	require.True(t, dispatch.Send)
	require.Equal(t, maximum, call.Limit)
	return dispatch
}
func (f *costGateway) settle(t *testing.T, d gatewayapp.Dispatch, actual int64) gateway.Record {
	t.Helper()
	usage := gateway.Usage{Output: actual}
	purchase, err := d.Route.Purchase.Cost(usage)
	require.NoError(t, err)
	receipt := gateway.Receipt{Body: json.RawMessage(`{"choices":[{"message":{"content":"original"}}]}`), Usage: usage, PurchaseMicros: purchase}
	require.NoError(t, f.store.SaveReceipt(t.Context(), d.Call.ID, d.Attempt, receipt))
	result, err := f.store.Settle(t.Context(), d.Call.ID)
	require.NoError(t, err)
	return result
}
