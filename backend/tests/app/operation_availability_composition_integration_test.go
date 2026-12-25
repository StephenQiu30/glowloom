package app_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/trace/noop"
	"go.uber.org/zap"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/identityruntime"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/storageoperator"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	gatewayapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/routerfixture"
)

// The synthetic Agent forwards only the form command. The Go callback verifies
// the real session, scope, project, quote and payer. No supplier is configured.
type quoteAdmissionFixture struct {
	creation aigateway.Creation
}

func (a *quoteAdmissionFixture) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || r.URL.Path != "/internal/agent/direct-creations" {
		http.NotFound(w, r)
		return
	}
	var input struct {
		contract.DirectCreationRequest
		Quote string `json:"quote_items_json"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	input.QuoteItemsJSON = json.RawMessage(input.Quote)
	out, err := a.creation.ExecuteDirectCreation(r.Context(), &input.DirectCreationRequest)
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status_code": out.StatusCode, "problem_code": out.ProblemCode, "payload_json": string(out.PayloadJSON)})
}

type unexpectedQuoteProvider struct{ t *testing.T }

func (p unexpectedQuoteProvider) Send(context.Context, gatewayapp.Dispatch, func(json.RawMessage) error) (domain.Receipt, error) {
	p.t.Error("unavailable model must never dispatch")
	return domain.Receipt{}, domain.ErrUnavailable
}

// This regression uses the production router, real session/scope middleware and
// real runtime role. Catalog evidence and funds are synthetic and isolated; it
// never starts a worker or calls a supplier.
func TestBusinessRouterComposesExecutionAvailabilityForQuotesAndConfirmation(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_AVAILABILITY_HTTP_DB_DSN")
	if dsn == "" {
		t.Skip("requires the task-owned availability database")
	}
	parsed, err := url.Parse(dsn)
	require.NoError(t, err)
	require.Equal(t, "/glowloom_availability_20261109", parsed.Path, "never run this fixture against a business database")
	owner, err := db.Open(t.Context(), dsn, noop.NewTracerProvider())
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, owner.Close()) })
	var database string
	require.NoError(t, owner.DB.Raw(`SELECT current_database()`).Row().Scan(&database))
	require.Equal(t, "glowloom_availability_20261109", database)
	query := parsed.Query()
	query.Set("options", "-c role=glowloom_app")
	parsed.RawQuery = query.Encode()
	runtime, err := db.Open(t.Context(), parsed.String(), noop.NewTracerProvider())
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, runtime.Close()) })
	var role string
	require.NoError(t, runtime.DB.Raw(`SELECT current_user`).Row().Scan(&role))
	require.Equal(t, "glowloom_app", role)
	cfg := identityfixture.Configure(t, config.Config{Env: "local", HTTPAddr: "127.0.0.1:18089", PublicOrigin: "http://localhost:3000", ObjectStorage: businessUnitStorage(t)})
	environment, err := storageoperator.Configuration(*cfg.ObjectStorage)
	require.NoError(t, err)
	_, err = pgmedia.NewStorageRoutes(owner.DB).ApplyEnvironment(t.Context(), environment)
	require.NoError(t, err)
	account := identityfixture.Create(t, runtime.DB, cfg, "Synthetic availability HTTP", "SyntheticAvailability123")
	scope := identityfixture.Scope(t, runtime.DB, account.User.ID)
	cfg.AgentBusinessToken, cfg.AgentServiceToken = uuid.NewString(), uuid.NewString()
	server := httptest.NewServer(&quoteAdmissionFixture{creation: aigateway.Creation{
		Runtime: &aigateway.Runtime{DB: runtime.DB, Provider: unexpectedQuoteProvider{t}},
	}})
	t.Cleanup(server.Close)
	cfg.AgentOrigin = server.URL
	router, err := routerfixture.NewBusinessRouter(zap.NewNop(), nil, noop.NewTracerProvider(), cfg, runtime.DB, businessUnitRegistry(t), identityruntime.SessionDependencies{})
	require.NoError(t, err)
	call := func(method, path string, body any, key string) *httptest.ResponseRecorder {
		t.Helper()
		raw, err := json.Marshal(body)
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(t.Context(), method, path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", cfg.PublicOrigin)
		req.Header.Set("X-CSRF-Token", account.CSRFToken)
		req.Header.Set("X-Creation-Scope", scope.String())
		req.Header.Set("Idempotency-Key", key)
		req.AddCookie(&http.Cookie{Name: "glowloom_session", Value: account.Token})
		out := httptest.NewRecorder()
		router.ServeHTTP(out, req)
		return out
	}
	created := call("POST", "/api/projects", map[string]string{"name": "Synthetic availability", "aspect_ratio": "16:9", "style_type": "realistic"}, uuid.NewString())
	require.Equal(t, 201, created.Code, created.Body.String())
	var project struct {
		ID uuid.UUID `json:"id"`
	}
	require.NoError(t, json.Unmarshal(created.Body.Bytes(), &project))
	require.NotEqual(t, uuid.Nil, project.ID)
	// Publish through the same gateway used by the current catalog. A separate
	// platform administrator funds the creator's personal space.
	operator := identityfixture.Create(t, runtime.DB, cfg, "Synthetic operator", "SyntheticOperator123")
	require.NoError(t, owner.DB.Exec(`UPDATE identity."user" SET platform_role='platform_admin' WHERE id=?`, operator.User.ID).Error)
	admin := identityfixture.Session(t, runtime.DB, identity.Principal{ID: operator.User.ID, OrgID: operator.User.OrgID})
	store := gatewaypg.New(runtime.DB, admin, aigateway.Authority)
	model := uuid.New()
	modelKey := "000-router-availability-" + model.String()
	price := domain.Price{Input: 1000000, Output: 2000000, Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1"}
	require.NoError(t, store.PublishModel(t.Context(), domain.Model{ID: model, Name: modelKey, Protocol: "chat",
		Price: price, MaxInput: 8192, MaxOutput: 1000, PurchaseCap: 100000}))
	route := domain.Route{ID: uuid.New(), ModelID: model, Supplier: uuid.New(), Credential: uuid.New(), Group: uuid.NewString(),
		Protocol: "chat", BaseURL: "https://supplier.invalid/v1", UpstreamModel: "synthetic", Purchase: price}
	require.NoError(t, store.PublishRoute(t.Context(), route, []byte("synthetic"), "fixture", 1, 100))
	require.NoError(t, store.Grant(t.Context(), scope, uuid.NewString(), 100))
	// Follow the production keyset cursor so prior isolated test runs cannot
	// hide this fixture behind the first catalog page.
	catalogPath := "/api/models?project_id=" + project.ID.String() + "&capability=text.generate&mode=text_to_text&limit=200"
	found := false
	for page := 0; page < 1000; page++ {
		catalog := call("GET", catalogPath, nil, uuid.NewString())
		require.Equal(t, 200, catalog.Code, catalog.Body.String())
		var visible struct {
			Items []struct {
				ID        uuid.UUID `json:"id"`
				Available bool      `json:"available"`
			} `json:"items"`
			NextCursor *string `json:"next_cursor"`
		}
		require.NoError(t, json.Unmarshal(catalog.Body.Bytes(), &visible))
		for _, item := range visible.Items {
			if item.ID == model {
				found = item.Available
			}
		}
		if found || visible.NextCursor == nil {
			break
		}
		catalogPath = "/api/models?project_id=" + project.ID.String() + "&capability=text.generate&mode=text_to_text&limit=200&cursor=" + url.QueryEscape(*visible.NextCursor)
	}
	require.True(t, found, "real catalog must independently validate the synthetic fixture")
	body := map[string]any{"model_key": modelKey, "capability": "text.generate", "mode": "text_to_text", "prompt": "Synthetic bounded quote only", "params": map[string]any{"max_tokens": 100}, "output_count": 1, "force_regenerate": true, "media_inputs": []any{}}
	path := "/api/projects/" + project.ID.String() + "/free-operations"
	quoted := call("POST", path, body, uuid.NewString())
	require.Equal(t, 201, quoted.Code, quoted.Body.String())
	var quote struct {
		ID          uuid.UUID `json:"operation_id"`
		ConfirmKey  uuid.UUID `json:"confirm_key"`
		Confirmable bool      `json:"confirmable"`
	}
	require.NoError(t, json.Unmarshal(quoted.Body.Bytes(), &quote))
	require.NotEqual(t, uuid.Nil, quote.ID)
	require.True(t, quote.Confirmable)
	require.NotEqual(t, uuid.Nil, quote.ConfirmKey)
	// An explicit legacy draft can still be priced without its route. Retire
	// the alias and its supply before a fresh quote and confirmation.
	require.NoError(t, owner.DB.Exec(`UPDATE ai.model SET enabled=false WHERE id=?`, model).Error)
	require.NoError(t, owner.DB.Exec(`UPDATE ai.route SET enabled=false WHERE id=?`, route.ID).Error)
	rejected := call("POST", path, body, uuid.NewString())
	require.Equal(t, 409, rejected.Code, rejected.Body.String())
	require.Contains(t, rejected.Body.String(), `"code":"model_unavailable"`)
	confirm := call("POST", "/api/operations/"+quote.ID.String()+"/confirm", map[string]any{"project_id": project.ID}, quote.ConfirmKey.String())
	require.Equal(t, 409, confirm.Code, confirm.Body.String())
	// Ordinary form confirmations report the unavailable supply. quote_stale
	// is reserved for a changed storyboard or other expired quote inputs.
	require.Contains(t, confirm.Body.String(), `"code":"model_unavailable"`)
	var available, held, quotes, requests, changes int64
	require.NoError(t, owner.DB.Raw(`SELECT available, held,
		(SELECT count(*) FROM ai.quote WHERE scope_id=a.scope_id),
		(SELECT count(*) FROM ai.request WHERE scope_id=a.scope_id),
		(SELECT count(*) FROM ai.money_event WHERE scope_id=a.scope_id AND request_id IS NOT NULL)
		FROM ai.account a WHERE scope_id=?`, scope).Row().Scan(&available, &held, &quotes, &requests, &changes))
	require.EqualValues(t, 100, available)
	require.Zero(t, held)
	require.Zero(t, requests)
	require.Zero(t, changes)
	require.EqualValues(t, 1, quotes, "unavailable quote must not persist another operation")
}
