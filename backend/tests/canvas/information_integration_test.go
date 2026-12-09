package canvas_test

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

func TestIndependentCanvasInformationScopedLedgerPaginationAndMetadata(t *testing.T) {
	_, lifecycle := independentCanvasLifecycle(t)
	owner := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	runtime := canvasDB(t, "GLOWLOOM_TEST_CANVAS_M1_RUNTIME_DSN")
	account := identityfixture.Create(t, owner, identityfixture.Configure(t, config.Config{Env: "local", PublicOrigin: liveOrigin}), "Canvas test", uuid.NewString()+"Aa!")
	actor := identity.Principal{ID: account.User.ID, OrgID: account.User.OrgID, ScopeID: identityfixture.Scope(t, owner, account.User.ID),
		SessionID: account.Session.ID, CredentialEpoch: account.User.SessionEpoch, PlatformEpoch: account.User.PlatformEpoch, PlatformRole: account.User.PlatformRole}
	project, document := uuid.New(), uuid.New()
	require.NoError(t, owner.Exec(`INSERT INTO workspace.project(id,org_id,owner_id,owner_scope_id,initial_canvas_id,independent_canvas,name,aspect_ratio,style_type)
VALUES(?,?,?,?,?,true,'Information','16:9','realistic')`, project, actor.OrgID, actor.ID, actor.ScopeID, document).Error)
	registration := application.ProjectRegistration{OperationID: uuid.New(), ProjectID: project, CanvasID: document, OrgID: actor.OrgID, ScopeID: actor.ScopeID, Name: "Information"}
	state, err := lifecycle.RegisterProject(t.Context(), registration)
	require.NoError(t, err)
	require.Equal(t, application.ProjectRegistered, state)
	service := canvaswire.NewInformation(runtime, lifecycle)
	got, err := service.Read(t.Context(), actor, document, 1, 20)
	if err != nil {
		t.Fatal(err)
	}
	if got.OwnerName != "Canvas test" || got.ID != document || got.ProjectID != project || got.Revision != 1 || got.CreatedAt.IsZero() || got.UpdatedAt.Before(got.CreatedAt) || got.Usage.Currency != "CNY" || got.Usage.SettledMicros != "0" || got.Usage.TaskCount != "0" || len(got.Usage.Entries) != 0 {
		t.Fatalf("metadata or empty facts: %+v", got)
	}
	seed := func(canvas uuid.UUID, confirmed bool, charge int64) uuid.UUID {
		t.Helper()
		id := uuid.New()
		source, _ := json.Marshal(map[string]any{"canvas_id": canvas.String(), "node_id": uuid.NewString(), "revision": 1})
		var at *time.Time
		if confirmed {
			now := time.Now().UTC()
			at = &now
		}
		if err := owner.Exec(`INSERT INTO operation.operation(id,project_id,target_type,capability,mode,model_profile_version_id,input_hash,origin,status,region,confirmed_at,source_context) VALUES(?,?,'free','image.generate','text2image',?,'information-fixture','canvas','completed','domestic',?,?::jsonb)`, id, project, uuid.New(), at, string(source)).Error; err != nil {
			t.Fatal(err)
		}
		for _, kind := range []string{"settle", "reserve", "release", "provider_overage"} {
			if err := owner.Exec(`INSERT INTO billing.ledger_entry(id,project_id,entry_type,amount_micros,operation_id,model_key) VALUES(?,?,?,?,?,'information-model')`, uuid.New(), project, kind, charge, id).Error; err != nil {
				t.Fatal(err)
			}
		}
		return id
	}
	for range 21 {
		seed(document, true, 1000001)
	}
	seed(document, false, 999999999)
	seed(uuid.New(), true, 999999999)
	got, err = service.Read(t.Context(), actor, document, 1, 20)
	if err != nil {
		t.Fatal(err)
	}
	if got.Usage.SettledMicros != "21000021" || got.Usage.TaskCount != "21" || len(got.Usage.Entries) != 20 || got.Usage.NextPage == nil || *got.Usage.NextPage != 2 {
		t.Fatalf("scoped charges: %+v", got.Usage)
	}
	for _, size := range []int{10, 50} {
		sized, sizeErr := service.Read(t.Context(), actor, document, 1, size)
		if sizeErr != nil || len(sized.Usage.Entries) != min(size, 21) || (sized.Usage.NextPage != nil) != (size < 21) {
			t.Fatalf("page size %d: %+v, %v", size, sized.Usage, sizeErr)
		}
	}
	last, err := service.Read(t.Context(), actor, document, 2, 20)
	if err != nil {
		t.Fatal(err)
	}
	if len(last.Usage.Entries) != 1 || last.Usage.NextPage != nil || last.Usage.SettledMicros != got.Usage.SettledMicros {
		t.Fatalf("last page: %+v", last.Usage)
	}
	for _, entry := range got.Usage.Entries {
		if entry.ID == last.Usage.Entries[0].ID {
			t.Fatal("overlapping ledger pages")
		}
	}
	mismatchedScope := actor
	mismatchedScope.ScopeID = uuid.New()
	if _, err = service.Read(t.Context(), mismatchedScope, document, 1, 20); err == nil {
		t.Fatal("cross-scope read allowed")
	}
	if _, err = service.Read(t.Context(), actor, document, 0, 20); err == nil {
		t.Fatal("invalid page accepted")
	}
	if _, err = service.Read(t.Context(), actor, uuid.New(), 1, 20); err == nil {
		t.Fatal("missing canvas read allowed")
	}
	state, err = lifecycle.AbortProject(t.Context(), registration)
	require.NoError(t, err)
	require.Equal(t, application.ProjectAborted, state)
	if _, err = service.Read(t.Context(), actor, document, 1, 20); err == nil {
		t.Fatal("deleted canvas read allowed")
	}
}
