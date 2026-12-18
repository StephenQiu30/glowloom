package crypto_test

import (
	"testing"

	"github.com/google/uuid"

	gwcrypto "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/crypto"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

func TestKeyringSealUnsealAndMultiVersionRotation(t *testing.T) {
	k1, err := gwcrypto.NewKeyring(`[{"id":"v1","key":"0123456789abcdef0123456789abcdef"}]`, "")
	if err != nil {
		t.Fatalf("new keyring v1: %v", err)
	}
	chID := uuid.New()
	credID := uuid.New()
	secret := model.CredentialSecret{APIKey: "sk-openrouter-test-9876"}

	ct, keyID, err := k1.Seal(chID, credID, secret)
	if err != nil {
		t.Fatalf("seal: %v", err)
	}
	if keyID != "v1" {
		t.Fatalf("expected keyID v1, got %s", keyID)
	}
	if got := gwcrypto.MaskLast4(secret); got != "9876" {
		t.Fatalf("expected last4 9876, got %s", got)
	}

	// Rotate to v2 as active while keeping v1 for decrypting existing rows.
	k2, err := gwcrypto.NewKeyring(`[{"id":"v2","key":"fedcba9876543210fedcba9876543210"},{"id":"v1","key":"0123456789abcdef0123456789abcdef"}]`, "")
	if err != nil {
		t.Fatalf("new keyring v2: %v", err)
	}
	if k2.ActiveKeyID() != "v2" {
		t.Fatalf("expected active v2, got %s", k2.ActiveKeyID())
	}
	out, err := k2.Unseal(keyID, chID, credID, ct)
	if err != nil {
		t.Fatalf("unseal old v1 ciphertext with rotated keyring: %v", err)
	}
	if out.APIKey != secret.APIKey {
		t.Fatalf("expected %q, got %q", secret.APIKey, out.APIKey)
	}
	// Wrong channel AAD must fail decryption.
	if _, err := k2.Unseal(keyID, uuid.New(), credID, ct); err == nil {
		t.Fatalf("expected AAD mismatch error")
	}
}
