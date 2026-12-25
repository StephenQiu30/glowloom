package aigateway_test

import (
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/crypto"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
)

func TestKeyringRotationPreservesFingerprint(t *testing.T) {
	oldKeys := `[{"id":"v1","key":"1111111111111111111111111111111111111111111111111111111111111111"}]`
	rotatedKeys := `[{"id":"v2","key":"2222222222222222222222222222222222222222222222222222222222222222"},{"id":"v1","key":"1111111111111111111111111111111111111111111111111111111111111111"}]`

	kr1, err := crypto.NewKeyring(oldKeys, "")
	if err != nil {
		t.Fatalf("NewKeyring v1: %v", err)
	}
	kr2, err := crypto.NewKeyring(rotatedKeys, "")
	if err != nil {
		t.Fatalf("NewKeyring v2: %v", err)
	}
	secret := model.CredentialSecret{APIKey: "sk-live-secret-1234"}
	if kr1.Fingerprint("chan-1", secret) != kr2.Fingerprint("chan-1", secret) {
		t.Fatalf("expected fingerprint to remain stable across master key rotation")
	}
	if kr2.ActiveKeyID() != "v2" {
		t.Fatalf("expected active key id v2, got %q", kr2.ActiveKeyID())
	}
}

func TestGatewayRuntimeFailsClosedWithoutMasterKeyOutsideLocal(t *testing.T) {
	_, err := aigateway.New(nil, config.Config{
		Env:                     "production",
		CredentialRequestMACKey: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
	})
	if err == nil {
		t.Fatalf("expected production gateway runtime without GLOWLOOM_GATEWAY_MASTER_KEYS to fail closed")
	}
}
