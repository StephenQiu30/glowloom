// Package crypto provides single-master-key multi-version AES-256-GCM credential
// sealing, unsealing, masking, and HMAC-SHA256 fingerprinting for the AI Gateway.
package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

const (
	nonceSize = 12
	keySize   = 32
)

// KeyEntry describes one symmetric master key version in GLOWLOOM_GATEWAY_MASTER_KEYS.
type KeyEntry struct {
	ID  string `json:"id"`
	Key string `json:"key"`
}

// Keyring seals and unseals gateway credentials with smooth multi-version key rotation.
type Keyring struct {
	activeID string
	keys     map[string][]byte
	macKey   []byte
}

// NewKeyring builds a Keyring from GLOWLOOM_GATEWAY_MASTER_KEYS (JSON array, single
// base64/hex 32-byte key, or optional deterministic fallback seed for local/dev setups).
// When rotating keys by prepending a newer key to the JSON array, macKey stays pinned
// to the oldest (last) root entry so credential deduplication fingerprints remain stable.
func NewKeyring(masterKeysRaw, fallbackSeed string) (*Keyring, error) {
	keys := make(map[string][]byte)
	var activeID string
	var fingerprintKeyID string

	raw := strings.TrimSpace(masterKeysRaw)
	if raw != "" {
		if strings.HasPrefix(raw, "[") {
			var entries []KeyEntry
			if err := json.Unmarshal([]byte(raw), &entries); err != nil {
				return nil, fmt.Errorf("parse GLOWLOOM_GATEWAY_MASTER_KEYS JSON: %w", err)
			}
			if len(entries) == 0 {
				return nil, errors.New("GLOWLOOM_GATEWAY_MASTER_KEYS must contain at least one key")
			}
			for _, e := range entries {
				id := strings.TrimSpace(e.ID)
				if id == "" {
					return nil, errors.New("gateway master key entry missing id")
				}
				decoded, err := decodeKeyMaterial(e.Key)
				if err != nil {
					return nil, fmt.Errorf("decode gateway master key %q: %w", id, err)
				}
				keys[id] = decoded
				if activeID == "" {
					activeID = id
				}
				fingerprintKeyID = id
			}
		} else {
			decoded, err := decodeKeyMaterial(raw)
			if err != nil {
				return nil, fmt.Errorf("decode GLOWLOOM_GATEWAY_MASTER_KEYS: %w", err)
			}
			activeID = "default-v1"
			fingerprintKeyID = activeID
			keys[activeID] = decoded
		}
	} else if seed := strings.TrimSpace(fallbackSeed); seed != "" {
		activeID = "derived-v1"
		fingerprintKeyID = activeID
		derived := deriveKey([]byte(seed), "glowloom/gateway/aes-gcm/v1")
		keys[activeID] = derived
	} else {
		return nil, errors.New("gateway encryption key is not configured (set GLOWLOOM_GATEWAY_MASTER_KEYS)")
	}

	macKey := deriveKey(keys[fingerprintKeyID], "glowloom/gateway/fingerprint/v1")
	return &Keyring{
		activeID: activeID,
		keys:     keys,
		macKey:   macKey,
	}, nil
}

// ActiveKeyID returns the key_id used for newly sealed credentials.
func (k *Keyring) ActiveKeyID() string {
	if k == nil {
		return ""
	}
	return k.activeID
}

// Seal encrypts a CredentialSecret bound via AAD to (channelID, credentialID).
func (k *Keyring) Seal(channelID, credentialID uuid.UUID, secret model.CredentialSecret) ([]byte, string, error) {
	if k == nil {
		return nil, "", errors.New("gateway keyring not initialized")
	}
	if secret.IsEmpty() {
		return nil, "", fmt.Errorf("%w: empty credential secret", model.ErrInvalid)
	}
	key, ok := k.keys[k.activeID]
	if !ok {
		return nil, "", errors.New("active gateway master key missing")
	}
	plaintext, err := json.Marshal(secret)
	if err != nil {
		return nil, "", err
	}
	defer clear(plaintext)

	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, "", err
	}
	nonce := make([]byte, nonceSize)
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, "", err
	}
	aad := credentialAAD(channelID, credentialID)
	ciphertext := gcm.Seal(nonce, nonce, plaintext, aad)
	return ciphertext, k.activeID, nil
}

// Unseal decrypts a CredentialSecret using the stored keyID and AAD binding.
func (k *Keyring) Unseal(keyID string, channelID, credentialID uuid.UUID, ciphertext []byte) (model.CredentialSecret, error) {
	if k == nil {
		return model.CredentialSecret{}, errors.New("gateway keyring not initialized")
	}
	key, ok := k.keys[keyID]
	if !ok {
		return model.CredentialSecret{}, fmt.Errorf("unknown gateway encryption key_id %q", keyID)
	}
	if len(ciphertext) <= nonceSize {
		return model.CredentialSecret{}, errors.New("corrupt credential ciphertext")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return model.CredentialSecret{}, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return model.CredentialSecret{}, err
	}
	nonce := ciphertext[:nonceSize]
	sealed := ciphertext[nonceSize:]
	plaintext, err := gcm.Open(nil, nonce, sealed, credentialAAD(channelID, credentialID))
	if err != nil {
		return model.CredentialSecret{}, fmt.Errorf("decrypt gateway credential: %w", err)
	}
	defer clear(plaintext)

	var out model.CredentialSecret
	if err := json.Unmarshal(plaintext, &out); err != nil {
		return model.CredentialSecret{}, fmt.Errorf("decode gateway credential: %w", err)
	}
	return out, nil
}

// Fingerprint computes a stable HMAC-SHA256 hex digest for deduplication without storing plaintext.
func (k *Keyring) Fingerprint(channelScope string, secret model.CredentialSecret) string {
	mac := hmac.New(sha256.New, k.macKey)
	mac.Write([]byte(strings.ToLower(strings.TrimSpace(channelScope))))
	mac.Write([]byte{0})
	mac.Write([]byte(strings.TrimSpace(secret.PrimaryValue())))
	return hex.EncodeToString(mac.Sum(nil))
}

// MaskLast4 returns the last 4 visible characters for operator display (e.g. "...9a2f").
func MaskLast4(secret model.CredentialSecret) string {
	v := strings.TrimSpace(secret.APIKey)
	if v == "" {
		v = strings.TrimSpace(secret.AccessKeyID)
	}
	if len(v) <= 4 {
		return v
	}
	return v[len(v)-4:]
}

func credentialAAD(channelID, credentialID uuid.UUID) []byte {
	aad := make([]byte, 0, 32)
	aad = append(aad, channelID[:]...)
	aad = append(aad, credentialID[:]...)
	return aad
}

func deriveKey(seed []byte, domain string) []byte {
	mac := hmac.New(sha256.New, seed)
	mac.Write([]byte(domain))
	return mac.Sum(nil)
}

func decodeKeyMaterial(raw string) ([]byte, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, errors.New("empty key material")
	}
	if b, err := hex.DecodeString(s); err == nil && len(b) == keySize {
		return b, nil
	}
	if b, err := base64.StdEncoding.DecodeString(s); err == nil && len(b) == keySize {
		return b, nil
	}
	if b, err := base64.RawStdEncoding.DecodeString(s); err == nil && len(b) == keySize {
		return b, nil
	}
	if len(s) >= 16 {
		sum := sha256.Sum256([]byte(s))
		return sum[:], nil
	}
	return nil, errors.New("key must be 32 bytes (hex/base64) or a passphrase of at least 16 characters")
}
