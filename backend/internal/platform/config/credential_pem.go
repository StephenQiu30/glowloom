package config

import (
	"fmt"
	"io"
	"strings"
)

func credentialBytes(value string) ([]byte, error) {
	if value == "" {
		return nil, fmt.Errorf("%w: credential PEM environment is required", ErrInvalid)
	}
	value = strings.TrimSpace(strings.ReplaceAll(value, `\n`, "\n"))
	if len(value) > 16384 || value == "" {
		return nil, fmt.Errorf("%w: credential PEM exceeds input budget", ErrInvalid)
	}
	return []byte(value), nil
}

// CredentialPublicBytes resolves the configured public PEM environment variable.
func (c Config) CredentialPublicBytes() ([]byte, error) {
	return credentialBytes(c.CredentialPublicKeyPEM)
}

// CredentialPrivateBytes returns worker-only sealed-credential key material.
// Callers must clear the returned bytes; it never enters workflow payloads.
func (c Config) CredentialPrivateBytes() ([]byte, error) {
	return credentialBytes(c.CredentialPrivateKeyPEM)
}

// HasCredentialPrivateKey reports whether the provider worker has an explicit PEM key.
func (c Config) HasCredentialPrivateKey() bool {
	return strings.TrimSpace(c.CredentialPrivateKeyPEM) != ""
}

// Format prevents process configuration from exposing any env credentials.
func (Config) Format(state fmt.State, _ rune) {
	_, _ = io.WriteString(state, "[redacted application configuration]")
}
