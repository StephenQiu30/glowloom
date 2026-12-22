// Package agentfixture provisions the accounts and catalog used by cross-service Agent tests.
package agentfixture

import (
	"context"
	"net/url"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	identitydomain "github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

// CreationProject returns a verified project owner and their private project.
func CreationProject(t *testing.T, db *gorm.DB) (identity.Principal, uuid.UUID) {
	t.Helper()
	actor := identity.Principal{ID: uuid.New(), OrgID: uuid.New(), Role: identitydomain.RoleProducer}
	if err := db.Exec(`INSERT INTO workspace.organization(id,name) VALUES(?,'Agent canvas isolated fixture')`, actor.OrgID).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO identity."user"(id,org_id,login_name,display_name,password_hash,role,status,must_change_password)VALUES(?,?,?,'Agent canvas fixture','synthetic','producer','active',false)`, actor.ID, actor.OrgID, "agent-canvas-"+actor.ID.String()).Error; err != nil {
		t.Fatal(err)
	}
	actor = identityfixture.Session(t, db, actor)
	project := uuid.New()
	if err := db.Exec(`INSERT INTO workspace.project(id,org_id,owner_id,owner_scope_id,name,aspect_ratio,style_type)VALUES(?,?,?,?,'Agent canvas fixture','16:9','realistic')`, project, actor.OrgID, actor.ID, actor.ScopeID).Error; err != nil {
		t.Fatal(err)
	}
	return actor, project
}

// BusinessDatabase opens the app-role pool used by the Go business boundary.
func BusinessDatabase(t *testing.T, parsed *url.URL) *gorm.DB {
	t.Helper()
	runtimeURL := *parsed
	query := runtimeURL.Query()
	query.Set("options", "-c role=glowloom_app")
	runtimeURL.RawQuery = query.Encode()
	runtimeDB, err := gorm.Open(postgres.Open(runtimeURL.String()), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	runtimeConnection, err := runtimeDB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = runtimeConnection.Close() })
	var role string
	if err = runtimeDB.Raw(`SELECT current_user`).Scan(&role).Error; err != nil || role != "glowloom_app" {
		t.Fatal("restricted Go business role required", role, err)
	}
	return runtimeDB
}

// FundTextModel publishes a synthetic chat route and grants its owner 100 credits.
func FundTextModel(t *testing.T, db *gorm.DB, scope domain.Scope, fundingID uuid.UUID) (*gatewaypg.Store, gateway.Model) {
	t.Helper()
	actor := identity.Principal{ID: scope.ActorID, OrgID: scope.OrgID, ScopeID: scope.ScopeID}
	auth := func(_ context.Context, tx *gorm.DB, a identity.Principal, s, p uuid.UUID, _ bool) error {
		var n int64
		err := tx.Raw(`SELECT count(*) FROM workspace.creation_scope WHERE id=? AND owner_user_id=?`, s, a.ID).Scan(&n).Error
		if err != nil {
			return err
		}
		if n != 1 || a.ID != scope.ActorID || s != scope.ScopeID || p != uuid.Nil && p != scope.ProjectID {
			return gateway.ErrForbidden
		}
		return nil
	}
	store := gatewaypg.New(db, actor, auth).WithRunLimit(func(_ context.Context, tx *gorm.DB, id uuid.UUID) (*int64, error) {
		var limit int64
		err := tx.Raw(`SELECT budget_micros FROM agent_business.run_authorization WHERE root_run_id=?`, id).Scan(&limit).Error
		limit /= 100000
		return &limit, err
	})
	price := gateway.Price{Output: 100000000000, Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1"}
	model := gateway.Model{ID: uuid.New(), Name: "cost-" + uuid.NewString(), Protocol: "chat", Price: price, MaxInput: 8192, MaxOutput: 1000, PurchaseCap: 100000000}
	require.NoError(t, store.PublishModel(t.Context(), model))
	purchase := price
	purchase.Output = 1000000
	route := gateway.Route{ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(), Credential: uuid.New(), Group: uuid.NewString(), Protocol: "chat", BaseURL: "https://8.8.8.8/v1", UpstreamModel: "fixture", Purchase: purchase}
	require.NoError(t, store.PublishRoute(t.Context(), route, []byte("synthetic"), "fixture", 100, 10000))
	require.NoError(t, store.Grant(t.Context(), scope.ScopeID, "fixture/"+fundingID.String(), 100))
	return store, model
}
