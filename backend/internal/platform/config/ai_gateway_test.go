package config

import (
	"errors"
	"strings"
	"testing"
)

func TestEffectiveAIGatewayOriginAndTokenFallback(t *testing.T) {
	cfg := Config{
		AgentOrigin:       "http://agent:4401",
		AgentServiceToken: strings.Repeat("a", 32),
	}
	if got := cfg.EffectiveAIGatewayOrigin(); got != "http://agent:4401" {
		t.Fatalf("expected fallback to AgentOrigin, got %q", got)
	}
	if got := cfg.EffectiveAIGatewayServiceToken(); got != cfg.AgentServiceToken {
		t.Fatalf("expected fallback to AgentServiceToken, got %q", got)
	}

	cfg.AIGatewayOrigin = "http://ai-gateway:4402"
	cfg.AIGatewayServiceToken = strings.Repeat("g", 32)
	if got := cfg.EffectiveAIGatewayOrigin(); got != "http://ai-gateway:4402" {
		t.Fatalf("expected dedicated AIGatewayOrigin, got %q", got)
	}
	if got := cfg.EffectiveAIGatewayServiceToken(); got != cfg.AIGatewayServiceToken {
		t.Fatalf("expected dedicated AIGatewayServiceToken, got %q", got)
	}
}

func TestValidateAIGatewayConfig(t *testing.T) {
	base := Config{
		Env:                            "local",
		HTTPAddr:                       "127.0.0.1:8080",
		PublicOrigin:                   "http://localhost:3000",
		WorkerHealthAddr:               ":8081",
		RelayHealthAddr:                ":8082",
		LogLevel:                       "info",
		CreditCommandRequestsPerMinute: 120,
	}

	badOrigin := base
	badOrigin.AIGatewayOrigin = "ftp://gateway:4402"
	if err := badOrigin.validate(); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected invalid scheme to fail validation, got %v", err)
	}

	shortToken := base
	shortToken.AIGatewayServiceToken = "too-short"
	if err := shortToken.validate(); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected short gateway token to fail validation, got %v", err)
	}

	good := base
	good.AIGatewayOrigin = "http://ai-gateway:4402"
	good.AIGatewayServiceToken = strings.Repeat("g", 32)
	if err := good.validate(); err != nil {
		t.Fatalf("expected valid gateway config, got %v", err)
	}
}
