package postgres

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// AccountDiscovery references one trusted preset to resolve the endpoint.
type AccountDiscovery struct {
	ID       uuid.UUID `json:"id" binding:"required"`
	Provider string    `json:"provider" binding:"required"`
	Preset   string    `json:"preset" binding:"required"`
	Key      string    `json:"key,omitempty"`
}

// DiscoveryResult exposes only the matched preset IDs and an opaque proof.
type DiscoveryResult struct {
	Ticket  string   `json:"ticket" binding:"required"`
	Granted []string `json:"granted" binding:"required"`
}

type discoveryEvidence struct {
	Credential                  uuid.UUID
	BaseURL, Fingerprint, KeyID string
	Sealed                      []byte
	Grants                      []string
	Presets                     map[string]string
	Expires                     int64
}

// Bind the short-lived evidence to this administrator, account and provider.
// Only the normal credential sealer receives the plaintext supplier key.
func (s *Store) discoveryCipher(secret []byte, id uuid.UUID, provider string) (cipher.AEAD, []byte, error) {
	if len(secret) != sha256.Size {
		return nil, nil, domain.ErrUnavailable
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte("glowloom/discovery/v1"))
	block, err := aes.NewCipher(mac.Sum(nil))
	if err != nil {
		return nil, nil, err
	}
	box, err := cipher.NewGCMWithRandomNonce(block)
	return box, mustJSON([]string{s.actor.ID.String(), s.actor.ScopeID.String(), id.String(), provider}), err
}

// DiscoverAccount probes once after releasing all database locks.
func (s *Store) DiscoverAccount(ctx context.Context, in AccountDiscovery, secret []byte, discover accountProbe, seal accountSeal, saved storedAccountProbe) (DiscoveryResult, error) {
	var result DiscoveryResult
	if in.ID == uuid.Nil || in.Preset == "" || in.Provider == "" || len(in.Key) > 8192 || strings.TrimSpace(in.Key) != in.Key || strings.ContainsAny(in.Key, "\r\n\x00") {
		return result, domain.ErrInvalid
	}
	box, aad, err := s.discoveryCipher(secret, in.ID, in.Provider)
	if err != nil {
		return result, err
	}
	var route domain.Route
	var proof discoveryEvidence
	var presets []accountPreset
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		docs, err := readModelPresetDocuments(tx, "", true)
		if err != nil {
			return err
		}
		for _, raw := range docs {
			var p accountPreset
			if err := json.Unmarshal(raw, &p); err != nil {
				return err
			}
			if p.Adapter != in.Provider {
				continue
			}
			presets = append(presets, p)
			if p.Key == in.Preset {
				route = p.probeRoute()
			}
		}
		endpoint, ok := application.KeyEndpointFor(route)
		if !ok || endpoint.Provider != in.Provider {
			return domain.ErrProviderKeyCheckUnsupported
		}
		proof.BaseURL = route.BaseURL
		if in.Key != "" {
			return nil
		}
		var stored struct {
			Credential uuid.UUID
			KeyID      string
			Ciphertext []byte
		}
		q := tx.Table("ai.supplier_account AS a").
			Select("a.credential_id AS credential, c.key_id, c.ciphertext").
			Joins("JOIN ai.credential c ON a.credential_id = c.id").
			Where("a.id = ? AND a.provider = ? AND a.base_url = ? AND c.state = ?", in.ID, in.Provider, route.BaseURL, "active").
			Scan(&stored)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrConflict
		}
		route.Credential, route.KeyID, route.Ciphertext = stored.Credential, stored.KeyID, stored.Ciphertext
		route.Supplier = in.ID
		proof.Credential = route.Credential
		return nil
	})
	if err != nil {
		return result, err
	}
	var grants []string
	if in.Key == "" {
		if saved == nil {
			return result, domain.ErrUnavailable
		}
		grants, err = saved(ctx, route)
	} else {
		if discover == nil || seal == nil {
			return result, domain.ErrUnavailable
		}
		grants, err = discover(ctx, route, in.Key)
		if err == nil {
			proof.Credential = uuid.New()
			proof.Fingerprint, err = accountFingerprint(in.Provider, route.BaseURL, in.Key, secret)
			if err == nil {
				proof.Sealed, proof.KeyID, err = seal(in.ID, proof.Credential)
			}
		}
	}
	if err != nil {
		return result, err
	}
	result.Granted = []string{}
	proof.Grants = []string{}
	proof.Presets = make(map[string]string)
	for _, p := range presets {
		if p.BaseURL != proof.BaseURL {
			continue
		}
		proof.Presets[p.Key] = p.LogicalName
		if slices.Contains(grants, p.Upstream) {
			proof.Grants = append(proof.Grants, p.Upstream)
			result.Granted = append(result.Granted, p.Key)
		}
	}
	proof.Expires = time.Now().Add(5 * time.Minute).Unix()
	result.Ticket = base64.RawURLEncoding.EncodeToString(box.Seal(nil, nil, mustJSON(proof), aad))
	return result, nil
}

func (s *Store) readDiscovery(in AccountOnboarding, secret []byte) (discoveryEvidence, error) {
	var proof discoveryEvidence
	box, aad, err := s.discoveryCipher(secret, in.ID, in.Provider)
	if err != nil {
		return proof, err
	}
	data, err := base64.RawURLEncoding.Strict().DecodeString(in.Ticket)
	if err != nil || len(data) < box.Overhead() {
		return proof, domain.ErrInvalid
	}
	raw, err := box.Open(nil, nil, data, aad)
	if err != nil || json.Unmarshal(raw, &proof) != nil || proof.Expires <= time.Now().Unix() {
		return proof, domain.ErrConflict
	}
	return proof, nil
}
