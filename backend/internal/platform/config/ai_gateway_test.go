package config

import (
	"errors"
	"strings"
	"testing"
)

func TestValidateAIGatewayConfig(t *testing.T) {
	base := Config{
		Env:                            "local",
		HTTPAddr:                       "127.0.0.1:8080",
		PublicOrigin:                   "http://localhost:3000",
		WorkerHealthAddr:               ":8081",
		RelayHealthAddr:                ":8082",
		LogLevel:                       "info",
		CreditCommandRequestsPerMinute: 120, AIGatewayConsumerSlots: 128, AIGatewayInteractiveReserved: 16,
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
	if err := good.validate(); !errors.Is(err, ErrInvalid) {
		t.Fatal("missing gateway callback credential accepted")
	}
	good.AIGatewayBusinessToken = good.AIGatewayServiceToken
	if err := good.validate(); !errors.Is(err, ErrInvalid) {
		t.Fatal("reused gateway credential accepted")
	}
	good.AIGatewayBusinessToken = strings.Repeat("b", 32)
	saturated := good
	saturated.AIGatewayInteractiveReserved = 128
	if err := saturated.validate(); !errors.Is(err, ErrInvalid) {
		t.Fatal("invalid interactive reserve accepted")
	}
	if err := good.validate(); err != nil {
		t.Fatalf("expected valid gateway config, got %v", err)
	}
}
