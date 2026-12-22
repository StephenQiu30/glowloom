package config

import (
	"fmt"
)

// ValidateIdentitySession checks identity session signing, verification, and receipt keys.
func (c Config) ValidateIdentitySession() error {
	anySet := c.IdentityJWTPrivateKey != "" || c.IdentityJWTVerifyKeys != "" || c.IdentityJWTActiveKID != "" || c.IdentityRefreshReceiptKey != ""
	if anySet && (c.IdentityJWTPrivateKey == "" || c.IdentityJWTVerifyKeys == "" || c.IdentityJWTActiveKID == "" || c.IdentityRefreshReceiptKey == "") {
		return fmt.Errorf("%w: identity session requires signing, verification, active kid and receipt keys", ErrInvalid)
	}
	if c.IdentityJWTPrivateKey != "" && c.IdentityJWTPrivateKey == c.IdentityRefreshReceiptKey {
		return fmt.Errorf("%w: signing and receipt keys must be independent", ErrInvalid)
	}
	if len(c.IdentityJWTPrivateKey) > 16384 || len(c.IdentityJWTVerifyKeys) > 65536 || len(c.IdentityRefreshReceiptKey) > 128 {
		return fmt.Errorf("%w: identity session key configuration too large", ErrInvalid)
	}
	if len(c.IdentityJWTActiveKID) > 128 {
		return fmt.Errorf("%w: active key ID too long", ErrInvalid)
	}
	return nil
}
