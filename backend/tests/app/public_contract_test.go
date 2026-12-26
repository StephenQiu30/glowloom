package app_test

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/tests/routerfixture"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/identityruntime"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/credentialproof"

	"github.com/swaggo/swag"
	"go.opentelemetry.io/otel/trace/noop"
	"go.uber.org/zap"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
)

func TestPublicRouterGeneratedSwaggerContract(t *testing.T) {
	// Check the current source contract without restoring removed generated files
	// or publishing the legacy Swagger endpoints.
	parser := swag.New(swag.SetParseDependency(1), swag.ParseUsingGoList(true), swag.SetTags("!business"), swag.SetDebugger(log.New(io.Discard, "", 0)))
	parser.ParseInternal = true
	parser.ParseFuncBody = true
	if err := parser.ParseAPI("../..", "internal/app/public_api.go", 100); err != nil {
		t.Fatalf("generate source contract: %v", err)
	}
	encoded, err := json.Marshal(parser.GetSwagger())
	if err != nil {
		t.Fatal(err)
	}
	var schema map[string]any
	if err := json.Unmarshal(encoded, &schema); err != nil {
		t.Fatal(err)
	}
	definitions, ok := schema["definitions"].(map[string]any)
	if !ok {
		t.Fatal("missing Swagger definitions")
	}
	definition := func(suffix string) map[string]any {
		for name, value := range definitions {
			if strings.HasSuffix(name, "runtimeclient."+suffix) {
				result, _ := value.(map[string]any)
				return result
			}
		}
		return nil
	}
	session := definition("SessionView")
	if session == nil {
		t.Fatal("missing Agent session Swagger definition")
	}
	required, ok := session["required"].([]any)
	if !ok {
		t.Fatal("Agent session fields are not required")
	}
	fields := make(map[string]bool)
	for _, field := range required {
		if name, ok := field.(string); ok {
			fields[name] = true
		}
	}
	for _, name := range []string{"actor_id", "org_id", "scope_id", "project_id", "id", "title", "execution_revision"} {
		if !fields[name] {
			t.Errorf("Agent session Swagger missing required %s", name)
		}
	}
	state := definition("AgentState")
	if state == nil {
		t.Fatal("missing Agent state Swagger definition")
	}
	properties, ok := state["properties"].(map[string]any)
	if !ok {
		t.Fatal("missing Agent state Swagger properties")
	}
	pending, ok := properties["pending_proposal"].(map[string]any)
	if !ok || pending["x-nullable"] != true {
		t.Fatal("pending_proposal must remain nullable in Swagger")
	}
	router, err := routerfixture.NewBusinessRouter(zap.NewNop(), nil, noop.NewTracerProvider(), config.Config{ObjectStorage: businessUnitStorage(t),
		Env: "local", HTTPAddr: "127.0.0.1:8080", PublicOrigin: "http://localhost:3000", IdentityKey: publicTestKey(t),
	}, &gorm.DB{}, businessUnitRegistry(t), identityruntime.SessionDependencies{})
	if err != nil {
		t.Fatal(err)
	}
	routes := make(map[string]struct{})
	// WebSocket upgrades have separate frame contracts and no HTTP fetch client.
	webSocketRoutes := map[string]bool{
		"/api/canvases/:id/live":   false,
		"/api/billing/wallet/live": false,
	}
	for _, route := range router.Routes() {
		if _, ok := webSocketRoutes[route.Path]; ok && route.Method == http.MethodGet {
			webSocketRoutes[route.Path] = true
			continue
		}
		routes[route.Method+" "+route.Path] = struct{}{}
	}
	for path, registered := range webSocketRoutes {
		if !registered {
			t.Errorf("WebSocket route missing: GET %s", path)
		}
	}
	if err := validatePublicSwagger(schema, routes); err != nil {
		t.Fatal(err)
	}
}

func TestPublicRouterRemovedAuthenticationRoutes(t *testing.T) {
	router, err := routerfixture.NewBusinessRouter(zap.NewNop(), nil, noop.NewTracerProvider(), config.Config{ObjectStorage: businessUnitStorage(t),
		Env: "local", HTTPAddr: "127.0.0.1:8080", PublicOrigin: "http://localhost:3000", IdentityKey: publicTestKey(t),
	}, &gorm.DB{}, businessUnitRegistry(t), identityruntime.SessionDependencies{})
	if err != nil {
		t.Fatal(err)
	}
	for _, route := range router.Routes() {
		if strings.HasPrefix(route.Path, "/api/auth/") || strings.HasPrefix(route.Path, "/api/accounts/") {
			t.Fatalf("removed authentication route remains registered: %s", route.Path)
		}
	}
	for _, path := range []string{"/api/auth/login", "/api/auth/me", "/api/auth/logout", "/api/auth/password"} {
		for _, method := range []string{http.MethodGet, http.MethodPost} {
			response := httptest.NewRecorder()
			router.ServeHTTP(response, httptest.NewRequestWithContext(t.Context(), method, path, nil))
			if response.Code != 404 {
				t.Fatalf("removed %s %s status %d, want 404", method, path, response.Code)
			}
		}
	}
}

func TestRetiredCatalogDiagnosticsStayOffPublicRouter(t *testing.T) {
	router, err := routerfixture.NewBusinessRouter(zap.NewNop(), nil, noop.NewTracerProvider(), config.Config{ObjectStorage: businessUnitStorage(t),
		Env: "local", HTTPAddr: "127.0.0.1:8080", PublicOrigin: "http://localhost:3000", IdentityKey: publicTestKey(t),
	}, &gorm.DB{}, businessUnitRegistry(t), identityruntime.SessionDependencies{})
	if err != nil {
		t.Fatal(err)
	}
	const id = "00000000-0000-4000-8000-000000000001"
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, "/api/admin/provider-checks/" + id},
		{http.MethodGet, "/api/admin/providers/" + id + "/checks"},
		{http.MethodGet, "/api/admin/providers/" + id + "/test-models"},
		{http.MethodPost, "/api/admin/providers/" + id + "/checks/reachability"},
		{http.MethodPost, "/api/admin/provider-checks/" + id + "/query"},
		{http.MethodPost, "/api/admin/provider-checks/" + id + "/end-tracking"},
	} {
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, httptest.NewRequestWithContext(t.Context(), route.method, route.path, nil))
		if recorder.Code != http.StatusNotFound {
			t.Errorf("retired %s %s returned %d, want 404", route.method, route.path, recorder.Code)
		}
	}
	current := map[string]bool{
		"GET /api/ai/models":                       false,
		"POST /api/ai/chat/completions/quote":      false,
		"POST /api/ai/admin/text-releases":         false,
		"POST /api/ai/chat/completions":            false,
		"POST /api/ai/responses":                   false,
		"POST /api/ai/messages":                    false,
		"POST /api/ai/embeddings":                  false,
		"GET /api/ai/admin/presets":                false,
		"GET /api/ai/admin/channels":               false,
		"POST /api/ai/admin/channels/fetch-models": false,
		"GET /api/ai/admin/models":                 false,
		"GET /api/ai/admin/requests":               false,
		"GET /api/ai/admin/configuration":          false,
	}
	for _, route := range router.Routes() {
		key := route.Method + " " + route.Path
		if _, ok := current[key]; ok {
			current[key] = true
		}
	}
	for route, registered := range current {
		if !registered {
			t.Errorf("current AI Gateway route %s is missing", route)
		}
	}
}

func TestPublicBusinessRoutesRequireSession(t *testing.T) {
	router, err := routerfixture.NewBusinessRouter(zap.NewNop(), nil, noop.NewTracerProvider(), config.Config{ObjectStorage: businessUnitStorage(t),
		Env: "local", HTTPAddr: "127.0.0.1:8080", PublicOrigin: "http://localhost:3000", IdentityKey: publicTestKey(t),
	}, &gorm.DB{}, businessUnitRegistry(t), identityruntime.SessionDependencies{})
	if err != nil {
		t.Fatal(err)
	}
	identityRoutes := map[string]bool{
		"GET /api/announcements/public": true,
		"GET /api/auth-policy":          true, "POST /api/registrations": true,
		"POST /api/invitations/preview":      true,
		"POST /api/registrations/:id/resend": true, "POST /api/registrations/:id/verify": true, "POST /api/registrations/:id/complete": true,
		"POST /api/sessions": true, "GET /api/session": true, "POST /api/password-resets": true, "POST /api/password-resets/complete": true,
	}

	for _, route := range router.Routes() {
		if !strings.HasPrefix(route.Path, "/api/") || identityRoutes[route.Method+" "+route.Path] {
			continue
		}
		t.Run(route.Method+" "+route.Path, func(t *testing.T) {
			path := route.Path
			var body io.Reader
			wantStatus, wantCode := http.StatusUnauthorized, "session_invalid"
			switch route.Method + " " + route.Path {
			case "GET /api/ai/models", "POST /api/ai/chat/completions", "POST /api/ai/chat/completions/quote", "POST /api/ai/responses", "POST /api/ai/messages", "POST /api/ai/embeddings":
				wantStatus, wantCode = http.StatusUnauthorized, "integration_grant_invalid"
			case "GET /api/shared-profiles/:token":
				path = "/api/shared-profiles/invalid-token"
				wantStatus, wantCode = http.StatusNotFound, "not_found"
			case "GET /api/media-export-launch":
				// Native editors use an expiring capability instead of session
				// cookies. A missing capability must disclose no export data.
				wantStatus, wantCode = http.StatusNotFound, "not_found"
			case "GET /api/works/:work_id":
				// Published work projections are anonymous; all publication writes
				// still take the default session-required assertion below.
				path = "/api/works/not-a-uuid"
				wantStatus, wantCode = http.StatusUnprocessableEntity, "invalid_request"
			case "GET /api/skills/catalog":
				// Explore can read published metadata before sign-in. This router
				// has no Agent runtime, so the catalog reports its unavailable state.
				wantStatus, wantCode = http.StatusServiceUnavailable, "agent_unavailable"
			case "POST /api/invitations/continuation":
				body = strings.NewReader("{}")
				wantStatus, wantCode = http.StatusUnprocessableEntity, "invitation_invalid"
			case "POST /api/invitations/continuation/:flow":
				// A valid locator alone must be rejected without its HttpOnly cookie.
				path = "/api/invitations/continuation/2536a054-cc56-4cce-ac77-d76c5d173e7c"
				wantStatus, wantCode = http.StatusUnprocessableEntity, "invitation_invalid"
			case "POST /api/session/refresh":
				wantStatus, wantCode = http.StatusForbidden, "csrf_invalid"
			case "DELETE /api/sessions/:id":
				path = "/api/sessions/2536a054-cc56-4cce-ac77-d76c5d173e7c"
				wantStatus, wantCode = http.StatusForbidden, "csrf_invalid"
			}
			request := httptest.NewRequestWithContext(t.Context(), route.Method, path, body)
			if body != nil {
				request.Header.Set("Content-Type", "application/json")
			}
			request.Header.Set("Origin", "http://localhost:3000")
			request.Header.Set("Idempotency-Key", "2536a054-cc56-4cce-ac77-d76c5d173e7c")
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			if response.Code != wantStatus {
				t.Fatalf("anonymous request status = %d, want %d", response.Code, wantStatus)
			}
			var problem struct {
				Code string `json:"code"`
			}
			if err := json.Unmarshal(response.Body.Bytes(), &problem); err != nil {
				t.Fatal(err)
			}
			if problem.Code != wantCode {
				t.Fatalf("anonymous problem = %q, want %q", problem.Code, wantCode)
			}
			for _, cookie := range response.Result().Cookies() {
				if cookie.Value != "" && (strings.Contains(cookie.Name, "access") || strings.Contains(cookie.Name, "refresh") || strings.Contains(cookie.Name, "csrf") || cookie.Name == "glowloom_session" || cookie.Name == "glowloom_invitation_flow") {
					t.Fatalf("anonymous route issued credential cookie %q", cookie.Name)
				}
			}
		})
	}
}

func TestPublicRouterRemovedSwaggerRoutes(t *testing.T) {
	router, err := routerfixture.NewBusinessRouter(zap.NewNop(), nil, noop.NewTracerProvider(), config.Config{ObjectStorage: businessUnitStorage(t),
		Env: "local", HTTPAddr: "127.0.0.1:8080", PublicOrigin: "http://localhost:3000", IdentityKey: publicTestKey(t),
	}, &gorm.DB{}, businessUnitRegistry(t), identityruntime.SessionDependencies{})
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{
		"/swagger/doc.json",
		"/swagger/index.html",
		"/swagger/swagger-initializer.js",
		"/swagger/swagger-ui.css",
		"/swagger/swagger-ui-bundle.js",
		"/swagger/swagger-ui-standalone-preset.js",
	} {
		t.Run(path, func(t *testing.T) {
			response := httptest.NewRecorder()
			router.ServeHTTP(response, httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil))
			if response.Code != http.StatusNotFound {
				t.Fatalf("status = %d, want 404", response.Code)
			}
		})
	}
}

func TestBusinessRouterValidatesListenerAndOriginByEnvironment(t *testing.T) {
	for _, tc := range []struct {
		name, env, address, origin string
		wantErr                    bool
	}{
		{"staging rejects http origin", "staging", "0.0.0.0:8080", "http://staging.glowloom.example", true},
		{"prod rejects http origin", "prod", "0.0.0.0:8080", "http://glowloom.example", true},
		{"invalid listener address", "local", "invalid-addr", "http://localhost:3000", true},
		{"staging accepts https and container listener", "staging", "0.0.0.0:8080", "https://staging.glowloom.example", false},
		{"prod accepts https and container listener", "prod", "0.0.0.0:8080", "https://glowloom.example", false},
		{"local accepts container listener", "local", "0.0.0.0:8080", "http://localhost:3000", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := routerfixture.NewBusinessRouter(zap.NewNop(), nil, noop.NewTracerProvider(), config.Config{
				ObjectStorage:     businessUnitStorage(t),
				Env:               tc.env,
				HTTPAddr:          tc.address,
				PublicOrigin:      tc.origin,
				IdentityKey:       publicTestKey(t),
				GatewayMasterKeys: strings.Repeat("ab", 32),
			}, &gorm.DB{}, businessUnitRegistry(t), identityruntime.SessionDependencies{})
			if tc.wantErr && err == nil {
				t.Fatalf("expected error for %+v", tc)
			}
			if !tc.wantErr && err != nil {
				t.Fatalf("unexpected error for %+v: %v", tc, err)
			}
		})
	}
}

func TestPublicSwaggerRejectsContractDrift(t *testing.T) {
	cases := []struct {
		name   string
		schema string
		routes map[string]struct{}
	}{
		{"undocumented route", `{"swagger":"2.0","paths":{"/api/projects":{"get":{"operationId":"listProjects"}}}}`, map[string]struct{}{"GET /api/projects": {}, "POST /api/projects": {}}},
		{"unregistered operation", `{"swagger":"2.0","paths":{"/api/projects":{"get":{"operationId":"listProjects"},"post":{"operationId":"createProject"}}}}`, map[string]struct{}{"GET /api/projects": {}}},
		{"empty operation ID", `{"swagger":"2.0","paths":{"/api/projects":{"get":{"operationId":" "}}}}`, map[string]struct{}{"GET /api/projects": {}}},
		{"duplicate operation ID", `{"swagger":"2.0","paths":{"/api/projects":{"get":{"operationId":"projects"},"post":{"operationId":"projects"}}}}`, map[string]struct{}{"GET /api/projects": {}, "POST /api/projects": {}}},
		{"internal schema path", `{"swagger":"2.0","paths":{"/internal/agent/runs":{"get":{"operationId":"internalRuns"}}}}`, map[string]struct{}{}},
		{"internal public path", `{"swagger":"2.0","paths":{"/api/internal/runs":{"get":{"operationId":"internalRuns"}}}}`, map[string]struct{}{"GET /api/internal/runs": {}}},
		{"provider callback", `{"swagger":"2.0","paths":{"/api/provider-callbacks/{provider_key}":{"post":{"operationId":"providerCallback"}}}}`, map[string]struct{}{"POST /api/provider-callbacks/:provider_key": {}}},
		{"proxy without public operations", `{"swagger":"2.0","paths":{"/api/projects":{"get":{"operationId":"listProjects"}}}}`, map[string]struct{}{"GET /api/projects": {}, "GET /api/platform/agent-governance/*path": {}}},
		{"proxy method not forwarded", `{"swagger":"2.0","paths":{"/api/platform/agent-governance/knowledge/projects":{"get":{"operationId":"listProjects"},"head":{"operationId":"checkProjects"}}}}`, map[string]struct{}{"GET /api/platform/agent-governance/*path": {}, "HEAD /api/platform/agent-governance/*path": {}}},
		{"empty schema", `{"swagger":"2.0","paths":{}}`, map[string]struct{}{}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var schema map[string]any
			if err := json.Unmarshal([]byte(tc.schema), &schema); err != nil {
				t.Fatal(err)
			}
			if err := validatePublicSwagger(schema, tc.routes); err == nil {
				t.Fatal("invalid public contract was accepted")
			}
		})
	}
}

func TestPublicSwaggerNormalizesPathParameters(t *testing.T) {
	var schema map[string]any
	if err := json.Unmarshal([]byte(`{"swagger":"2.0","paths":{"/api/projects/{pid}/canvases/{id}":{"get":{"operationId":"readCanvas"}}}}`), &schema); err != nil {
		t.Fatal(err)
	}
	routes := map[string]struct{}{"GET /api/projects/:pid/canvases/:id": {}, "GET /healthz": {}, "GET /swagger/doc.json": {}}
	if err := validatePublicSwagger(schema, routes); err != nil {
		t.Fatal(err)
	}
}

func TestPublicSwaggerMatchesAgentGovernanceProxy(t *testing.T) {
	var schema map[string]any
	if err := json.Unmarshal([]byte(`{"swagger":"2.0","paths":{"/api/platform/agent-governance/evals/datasets/{id}/cases":{"get":{"operationId":"listCases"}}}}`), &schema); err != nil {
		t.Fatal(err)
	}
	routes := map[string]struct{}{
		"GET /api/platform/agent-governance/*path":  {},
		"HEAD /api/platform/agent-governance/*path": {},
	}
	if err := validatePublicSwagger(schema, routes); err != nil {
		t.Fatal(err)
	}
}

func TestSwaggerRuntimeDefaultsDoNotHideNonEmptyDrift(t *testing.T) {
	static := map[string]any{"swagger": "2.0"}
	for _, tc := range []struct {
		name   string
		online map[string]any
		want   bool
	}{
		{"omitted metadata", map[string]any{"swagger": "2.0"}, true},
		{"empty runtime defaults", map[string]any{"swagger": "2.0", "host": "", "schemes": []any{}}, true},
		{"nonempty host", map[string]any{"swagger": "2.0", "host": "api.example.com"}, false},
		{"nonempty schemes", map[string]any{"swagger": "2.0", "schemes": []any{"https"}}, false},
		{"null schemes", map[string]any{"swagger": "2.0", "schemes": nil}, false},
		{"wrong schemes type", map[string]any{"swagger": "2.0", "schemes": ""}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := equivalentSwagger(static, tc.online); got != tc.want {
				t.Fatalf("equivalent = %v, want %v", got, tc.want)
			}
		})
	}
	if equivalentSwagger(map[string]any{"host": "configured.example"}, map[string]any{"host": ""}) {
		t.Fatal("explicit static host was discarded")
	}
}

func equivalentSwagger(static, online map[string]any) bool {
	if _, present := static["host"]; !present && online["host"] == "" {
		delete(online, "host")
	}
	if _, present := static["schemes"]; !present {
		if schemes, ok := online["schemes"].([]any); ok && len(schemes) == 0 {
			delete(online, "schemes")
		}
	}
	return reflect.DeepEqual(static, online)
}

func validatePublicSwagger(schema map[string]any, routes map[string]struct{}) error {
	if schema["swagger"] != "2.0" {
		return fmt.Errorf("public contract must be Swagger 2.0")
	}
	if base, present := schema["basePath"]; present && base != "/" {
		return fmt.Errorf("public paths already include /api; basePath must be /")
	}
	paths, ok := schema["paths"].(map[string]any)
	if !ok || len(paths) == 0 {
		return fmt.Errorf("public contract has no paths")
	}
	operations := make(map[string]struct{})
	ids := make(map[string]string)
	for path, value := range paths {
		if !publicContractPath(path) {
			return fmt.Errorf("non-public contract path: %s", path)
		}
		item, ok := value.(map[string]any)
		if !ok {
			return fmt.Errorf("invalid path item: %s", path)
		}
		for method, value := range item {
			switch method {
			case "get", "post", "put", "patch", "delete", "head", "options":
			default:
				if method == "parameters" || strings.HasPrefix(method, "x-") {
					continue
				}
				return fmt.Errorf("unsupported path item field %s: %s", method, path)
			}
			operation, ok := value.(map[string]any)
			if !ok {
				return fmt.Errorf("invalid operation: %s %s", method, path)
			}
			id, ok := operation["operationId"].(string)
			if !ok || strings.TrimSpace(id) == "" {
				return fmt.Errorf("missing operationId: %s %s", method, path)
			}
			key := strings.ToUpper(method) + " " + path
			if previous, duplicate := ids[id]; duplicate {
				return fmt.Errorf("duplicate operationId %s: %s and %s", id, previous, key)
			}
			ids[id] = key
			operations[key] = struct{}{}
		}
	}
	if len(operations) == 0 {
		return fmt.Errorf("public contract has no operations")
	}
	const governancePrefix = "/api/platform/agent-governance/"
	publicRoutes := make(map[string]struct{})
	governanceMethods := make(map[string]bool)
	for route := range routes {
		parts := strings.SplitN(route, " ", 2)
		if len(parts) != 2 {
			return fmt.Errorf("invalid registered route: %s", route)
		}
		if !strings.HasPrefix(parts[1], "/api/") && parts[1] != "/api" {
			continue
		}
		if !publicContractPath(parts[1]) {
			return fmt.Errorf("non-public API route: %s", route)
		}
		// Gin registers all methods for the transport. The proxy forwards only
		// business methods, and Swagger describes their concrete operations.
		if parts[1] == governancePrefix+"*path" {
			switch parts[0] {
			case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
				governanceMethods[parts[0]] = true
			}
			continue
		}
		segments := strings.Split(parts[1], "/")
		for i, segment := range segments {
			if strings.HasPrefix(segment, ":") {
				segments[i] = "{" + strings.TrimPrefix(segment, ":") + "}"
			}
		}
		key := parts[0] + " " + strings.Join(segments, "/")
		publicRoutes[key] = struct{}{}
		if _, documented := operations[key]; !documented {
			return fmt.Errorf("registered route has no Swagger operation: %s", key)
		}
	}
	matchedGovernance := false
	for operation := range operations {
		if _, registered := publicRoutes[operation]; !registered {
			method, path, _ := strings.Cut(operation, " ")
			if governanceMethods[method] && strings.HasPrefix(path, governancePrefix) {
				matchedGovernance = true
				continue
			}
			return fmt.Errorf("Swagger operation has no registered route: %s", operation)
		}
	}
	if len(governanceMethods) > 0 && !matchedGovernance {
		return fmt.Errorf("Agent governance proxy has no Swagger operations")
	}
	return nil
}

func publicContractPath(path string) bool {
	lower := strings.ToLower(path)
	return strings.HasPrefix(path, "/api/") && !strings.HasPrefix(lower, "/api/internal/") &&
		lower != "/api/internal" && !strings.Contains(lower, "callback") && !strings.Contains(lower, "webhook")
}

func publicTestKey(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "identity.key")
	if err := credentialproof.CreateFile(path); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}
