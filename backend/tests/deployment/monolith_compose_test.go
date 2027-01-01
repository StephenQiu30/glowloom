package deployment_test

import (
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/spf13/viper"
)

func repoRoot(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("resolve test file path")
	}
	return filepath.Clean(filepath.Join(filepath.Dir(file), "..", "..", ".."))
}

func composeConfig(t *testing.T, name string) *viper.Viper {
	t.Helper()
	v := viper.New()
	v.SetConfigFile(filepath.Join(repoRoot(t), name))
	if err := v.ReadInConfig(); err != nil {
		t.Fatalf("read %s: %v", name, err)
	}
	return v
}

func TestLocalAgentWaitsForGatewayReadiness(t *testing.T) {
	v := composeConfig(t, "docker-compose.yml")
	if v.GetString("services.agent.depends_on.ai-gateway.condition") != "service_healthy" {
		t.Fatal("the agent must wait for gateway readiness")
	}
	// Both roles boot the same Node distribution. Under load the first HTTP
	// check can take longer than the old gateway timeout.
	const gateway = "services.ai-gateway.healthcheck."
	const agent = "services.agent.healthcheck."
	for _, key := range []string{"start_period", "timeout"} {
		budget := v.GetDuration(gateway + key)
		if budget <= 0 || budget < v.GetDuration(agent+key) {
			t.Errorf("gateway readiness %s = %s, shorter than agent startup budget", key, budget)
		}
	}
	probe := strings.Join(v.GetStringSlice(gateway+"test"), " ")
	if !strings.Contains(probe, "127.0.0.1:4420/readyz") || v.GetDuration(gateway+"interval") > v.GetDuration(agent+"interval") {
		t.Error("expected a timely local gateway readiness probe")
	}
}

func TestComposeUsesModularMonolithTopologyWithGRPC(t *testing.T) {
	v := composeConfig(t, "docker-compose.yml")
	services := v.GetStringMap("services")
	for _, expected := range []string{"frontend", "backend", "canvas", "agent", "workspace", "ai-gateway"} {
		if _, ok := services[expected]; !ok {
			t.Errorf("expected service %q in docker-compose.yml", expected)
		}
	}
	for _, retired := range []string{"creation", "media", "worker", "relay", "canvas-runtime", "gateway"} {
		if _, ok := services[retired]; ok {
			t.Errorf("retired microservice container %q must not remain in docker-compose.yml", retired)
		}
	}
	for key, want := range map[string]string{
		"services.backend.environment.GLOWLOOM_AI_GATEWAY_CONSUMER_SLOTS":       "${GLOWLOOM_AI_GATEWAY_CONSUMER_SLOTS:-128}",
		"services.backend.environment.GLOWLOOM_AI_GATEWAY_INTERACTIVE_RESERVED": "${GLOWLOOM_AI_GATEWAY_INTERACTIVE_RESERVED:-16}",
		"services.backend.environment.GLOWLOOM_AI_GATEWAY_ORIGIN":               "http://ai-gateway:4420",
		"services.agent.environment.GLOWLOOM_AI_GATEWAY_ORIGIN":                 "http://ai-gateway:4420",
		"services.agent.environment.GLOWLOOM_AGENT_ROLE":                        "agent",
		"services.ai-gateway.environment.GLOWLOOM_AGENT_ROLE":                   "gateway",
		"services.ai-gateway.environment.GLOWLOOM_AI_GATEWAY_BUSINESS_ORIGIN":   "http://backend:8080",
		"services.backend.environment.GLOWLOOM_CANVAS_RUNTIME_URL":              "grpc://canvas:4402",
		"services.backend.environment.GLOWLOOM_AGENT_ORIGIN":                    "http://agent:4401",
		"services.backend.environment.GLOWLOOM_AGENT_BUSINESS_GRPC_ADDR":        "0.0.0.0:4403",
		"services.agent.environment.GLOWLOOM_AGENT_BUSINESS_ORIGIN":             "http://backend:8080",
	} {
		if got := v.GetString(key); got != want {
			t.Errorf("%s = %q, want %q", key, got, want)
		}
	}
	for _, forbidden := range []string{"services.ai-gateway.ports", "services.ai-gateway.environment.GLOWLOOM_AI_GATEWAY_CONSUMER_SLOTS", "services.ai-gateway.environment.GLOWLOOM_AI_GATEWAY_INTERACTIVE_RESERVED", "services.ai-gateway.environment.GLOWLOOM_AGENT_SERVICE_TOKEN", "services.ai-gateway.environment.GLOWLOOM_AGENT_DB_DSN", "services.agent.environment.GLOWLOOM_AI_GATEWAY_BUSINESS_TOKEN", "services.agent.environment.GLOWLOOM_AI_GATEWAY_SERVICE_TOKEN", "services.backend.environment.GLOWLOOM_AI_GATEWAY_AGENT_TOKEN"} {
		if v.IsSet(forbidden) {
			t.Errorf("independent Gateway isolation failed at %s", forbidden)
		}
	}
	if v.IsSet("services.agent.environment.GLOWLOOM_AGENT_BUSINESS_GRPC_ADDR") {
		t.Error("services.agent must communicate with Go over HTTP, not GLOWLOOM_AGENT_BUSINESS_GRPC_ADDR")
	}
}

func TestComposeRoutesCanvasThroughIndependentService(t *testing.T) {
	v := composeConfig(t, "docker-compose.yml")
	for key, want := range map[string]string{
		"services.canvas.build.context":                                 "./canvas",
		"services.canvas.build.additional_contexts.backend":             "service:backend",
		"services.canvas.environment.GLOWLOOM_CANVAS_RUNTIME_URL":       "grpc://127.0.0.1:4402",
		"services.canvas.environment.GLOWLOOM_CANVAS_AUTHORITY_ORIGIN":  "grpc://backend:4403",
		"services.backend.environment.GLOWLOOM_CANVAS_LIFECYCLE_ORIGIN": "grpc://canvas:4411",
		"services.backend.environment.GLOWLOOM_CANVAS_HTTP_ORIGIN":      "http://canvas:4410",
		"services.agent.environment.GLOWLOOM_AGENT_CANVAS_MCP_ORIGIN":   "http://canvas:4410",
		"services.frontend.build.args.GLOWLOOM_BACKEND_ORIGIN":          "http://backend:8080",
		"services.frontend.environment.GLOWLOOM_BACKEND_ORIGIN":         "http://backend:8080",
	} {
		if got := v.GetString(key); got != want {
			t.Errorf("%s = %q, want %q", key, got, want)
		}
	}
	if v.IsSet("services.canvas.ports") || v.IsSet("services.canvas.environment.GLOWLOOM_DB_DSN") {
		t.Error("Canvas must use its own database and remain on the private Compose network")
	}
	for _, name := range []string{"GLOWLOOM_COLLAB_RUNTIME_TOKEN", "GLOWLOOM_CANVAS_AUTHORITY_TOKEN", "GLOWLOOM_CANVAS_SERVICE_TOKEN"} {
		canvas := v.GetString("services.canvas.environment." + name)
		backend := v.GetString("services.backend.environment." + name)
		if canvas == "" || canvas != backend {
			t.Errorf("Canvas and Backend must receive the same configured %s", name)
		}
	}
}

func TestComposeUsesSeparateInfrastructureEntryPoint(t *testing.T) {
	files, err := filepath.Glob(filepath.Join(repoRoot(t), "docker-compose*.yml"))
	if err != nil || len(files) != 2 {
		t.Fatalf("expected only application and infrastructure Compose files, got %v: %v", files, err)
	}
	applications := composeConfig(t, "docker-compose.yml")
	environment := composeConfig(t, "docker-compose-env.yml")
	if !applications.GetBool("networks.default.external") || applications.GetString("networks.default.name") != environment.GetString("networks.default.name") {
		t.Fatal("applications must join the network owned by the infrastructure project")
	}
	for _, service := range []string{"postgres", "redis", "kafka"} {
		path := "services." + service
		if !environment.IsSet(path) || applications.IsSet(path) {
			t.Errorf("%s must run only in the infrastructure project", service)
		}
		if environment.IsSet(path+".ports") || !environment.IsSet(path+".volumes") {
			t.Errorf("%s must keep its data on a volume and listen on the private network", service)
		}
	}
}
