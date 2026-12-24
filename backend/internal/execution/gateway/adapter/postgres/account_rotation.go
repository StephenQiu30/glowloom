package postgres

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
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
	var routes []struct{ Document platformdb.JSONB }
	var fp string
	load := func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if err := advisoryLock(tx, "ai/account/"+id.String()); err != nil {
			return err
		}
		a = managedAccount{}
		q := tx.Table("ai.supplier_account AS a").
			Select("a.*,c.state").
			Joins("JOIN ai.credential c ON c.id=a.credential_id").
			Where("a.id=?", id).
			Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "a,c", Raw: true}}).
			Scan(&a)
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
		if err := tx.Table("ai.route AS r").
			Select("rc.document").
			Joins("JOIN ai.route_current rc ON rc.id=r.id").
			Where("r.credential_id=? AND r.enabled AND r.deleted_at IS NULL", previous).
			Order("r.id").
			Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "r", Raw: true}}).
			Scan(&routes).Error; err != nil {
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
			if err := tx.Table("ai.supplier_binding").
				Select("preset_key").
				Where("account_id=?", id).
				Order("preset_key").
				Limit(1).
				Row().Scan(&first); err != nil {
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
		if err := tx.Table("ai.quota").
			Select("concurrency,requests_per_minute AS rpm").
			Where("name=?", a.QuotaGroup).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&quota).Error; err != nil {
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
		if err := tx.Table("ai.credential").Create(map[string]any{
			"id":          credential,
			"supplier_id": id,
			"key_id":      keyID,
			"ciphertext":  cipher,
			"state":       "active",
		}).Error; err != nil {
			return err
		}
		for _, r := range serving {
			old := r.ID
			r.ID, r.Credential, r.PurchaseVersion = uuid.New(), credential, 0
			if err := insertRoute(tx, r, nil, "", quota.Concurrency, quota.RPM, true); err != nil {
				return err
			}
			if err := tx.Table("ai.route").Where("id=?", old).Update("enabled", false).Error; err != nil {
				return err
			}
			if err := tx.Table("ai.supplier_binding").Where("account_id=? AND route_id=?", id, old).Update("route_id", r.ID).Error; err != nil {
				return err
			}
		}
		if err := tx.Table("ai.credential").Where("id=?", previous).Update("state", "draining").Error; err != nil {
			return err
		}
		return tx.Table("ai.supplier_account").
			Where("id=?", id).
			Updates(map[string]any{
				"credential_id": credential,
				"fingerprint":   fp,
				"model_grants":  platformdb.MarshalJSONB(grants, "[]"),
				"verified_at":   gorm.Expr("clock_timestamp()"),
			}).Error
	})
}
