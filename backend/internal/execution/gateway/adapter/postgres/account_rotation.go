package postgres

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// RotateAccount switches all serving bindings atomically. In-flight attempts retain their original credential.
func (s *Store) RotateAccount(ctx context.Context, id, previous uuid.UUID, key string, macKey []byte, discover accountProbe, seal accountSeal) error {
	if id == uuid.Nil || previous == uuid.Nil || key == "" || len(key) > 8192 || strings.TrimSpace(key) != key || strings.ContainsAny(key, "\r\n\x00") {
		return domain.ErrInvalid
	}
	if discover == nil || seal == nil {
		return domain.ErrUnavailable
	}
	var probe domain.Route
	var unchanged bool
	var a managedAccount
	var routes []struct{ Document []byte }
	var fp string
	load := func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "ai/account/"+id.String()).Error; err != nil {
			return err
		}
		a = managedAccount{}
		q := tx.Raw(`SELECT a.*,c.state FROM ai.supplier_account a JOIN ai.credential c ON c.id=a.credential_id WHERE a.id=? FOR UPDATE OF a,c`, id).Scan(&a)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 || a.State != "active" {
			return domain.ErrConflict
		}
		var err error
		fp, err = accountFingerprint(a.Provider, a.BaseURL, key, macKey)
		if err != nil {
			return err
		}
		if fp == a.Fingerprint {
			unchanged = true
			return nil
		}
		if a.CredentialID != previous {
			return domain.ErrConflict
		}
		if err := reserveAccountFingerprint(tx, fp); err != nil {
			return err
		}
		routes = nil
		if err := tx.Raw(`SELECT rc.document FROM ai.route r JOIN ai.route_current rc ON rc.id=r.id WHERE r.credential_id=? AND r.enabled AND r.deleted_at IS NULL ORDER BY r.id FOR UPDATE OF r`, previous).Scan(&routes).Error; err != nil {
			return err
		}
		return nil
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := load(tx); err != nil || unchanged {
			return err
		}
		// A pending-only account can use its original preset to authenticate a replacement key.

		if len(routes) > 0 {
			if json.Unmarshal(routes[0].Document, &probe) != nil {
				return domain.ErrInvalid
			}
		} else {
			var first string
			if err := tx.Raw("SELECT preset_key FROM ai.supplier_binding WHERE account_id=? ORDER BY preset_key LIMIT 1", id).Row().Scan(&first); err != nil {
				return err
			}
			docs, err := readModelPresetDocuments(tx, first, true)
			if err != nil {
				return err
			}
			var preset accountPreset
			if len(docs) != 1 || json.Unmarshal(docs[0], &preset) != nil || preset.Adapter != a.Provider || preset.BaseURL != a.BaseURL {
				return domain.ErrUnavailable
			}
			probe = preset.probeRoute()
		}
		return nil
	})
	if err != nil || unchanged {
		return err
	}
	grants, err := discover(ctx, probe, key)
	if err != nil {
		return err
	}
	if grants == nil {
		grants = []string{}
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := load(tx); err != nil || unchanged {
			return err
		}
		if a.BaseURL != probe.BaseURL {
			return domain.ErrConflict
		}
		var serving []domain.Route
		for _, row := range routes {
			var r domain.Route
			if json.Unmarshal(row.Document, &r) != nil || r.Supplier != id || r.BaseURL != a.BaseURL || r.Group != a.QuotaGroup {
				return domain.ErrConflict
			}
			if !slices.Contains(grants, r.UpstreamModel) {
				return domain.ErrModelGrantPending
			}
			serving = append(serving, r)
		}
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		var quota struct{ Concurrency, RPM int }
		if err := tx.Raw("SELECT concurrency,requests_per_minute AS rpm FROM ai.quota WHERE name=? FOR UPDATE", a.QuotaGroup).Scan(&quota).Error; err != nil {
			return err
		}
		credential := uuid.New()
		cipher, keyID, err := seal(id, credential)
		if err != nil {
			return err
		}
		if len(cipher) == 0 || keyID == "" {
			return domain.ErrUnavailable
		}
		if err := tx.Exec("INSERT INTO ai.credential(id,supplier_id,key_id,ciphertext,state) VALUES(?,?,?,?,'active')", credential, id, keyID, cipher).Error; err != nil {
			return err
		}
		for _, r := range serving {
			old := r.ID
			r.ID, r.Credential, r.PurchaseVersion = uuid.New(), credential, 0
			if err := insertRoute(tx, r, nil, "", quota.Concurrency, quota.RPM, true); err != nil {
				return err
			}
			if err := tx.Exec("UPDATE ai.route SET enabled=false WHERE id=?", old).Error; err != nil {
				return err
			}
			if err := tx.Exec("UPDATE ai.supplier_binding SET route_id=? WHERE account_id=? AND route_id=?", r.ID, id, old).Error; err != nil {
				return err
			}
		}
		if err := tx.Exec("UPDATE ai.credential SET state='draining' WHERE id=?", previous).Error; err != nil {
			return err
		}
		return tx.Exec("UPDATE ai.supplier_account SET credential_id=?,fingerprint=?,model_grants=?::jsonb,verified_at=clock_timestamp() WHERE id=?", credential, fp, string(mustJSON(grants)), id).Error
	})
}
