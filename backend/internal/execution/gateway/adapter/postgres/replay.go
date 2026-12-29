package postgres

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// CallModel resolves an existing logical request before looking at a mutable alias.
// Admit still verifies the entire submitted input and current caller authority.
func (s *Store) CallModel(ctx context.Context, scope, run uuid.UUID, key, origin, name, protocol string) (domain.Model, error) {
	var model domain.Model
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, scope, uuid.Nil, false); err != nil {
			return err
		}
		var row struct{ Contract platformdb.JSONB }
		q := tx.Table("ai.request").
			Select("contract").
			Where("scope_id = ? AND actor_id = ? AND run_id IS NOT DISTINCT FROM ? AND idempotency_key = ? AND origin = ?",
				scope, s.actor.ID, nullable(run), key, origin).
			Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 1 {
			if json.Unmarshal(row.Contract, &model) != nil || model.Name != name || model.Protocol != protocol {
				return domain.ErrConflict
			}
			return nil
		}
		published, claimed, err := publishedWithApproval(tx, name, s.approvedSDK && protocol == "chat")
		if claimed || err != nil {
			if err == nil && protocol != published.Protocol {
				return domain.ErrUnavailable
			}
			model = published
			return err
		}
		bound := *s
		bound.db = tx
		model, err = bound.Model(ctx, name, protocol)
		return err
	})
	return model, err
}

// RevokeGrant stops new SDK admission without changing already acquired evidence.
func (s *Store) RevokeGrant(ctx context.Context, scope, id uuid.UUID) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, scope, uuid.Nil, false); err != nil {
			return err
		}
		r := tx.Table("ai.integration_grant").
			Where("id = ? AND scope_id = ? AND actor->>'ID' = ?", id, scope, s.actor.ID.String()).
			Update("revoked", true)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrForbidden
		}
		return nil
	})
}

// GrantModels reads only the immutable models explicitly permitted by this grant.
func (s *Store) GrantModels(ctx context.Context, scope uuid.UUID) ([]domain.Model, error) {
	result := []domain.Model{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, scope, uuid.Nil, false); err != nil {
			return err
		}
		var releases []struct{ ID uuid.UUID }
		if err := tx.Table("ai.logical_model AS m").
			Select("m.current_release_id AS id").
			Joins("JOIN ai.integration_grant g ON g.model_ids @> jsonb_build_array(m.id::text)").
			Where("g.id = ? AND g.scope_id = ? AND g.actor->>'ID' = ? AND NOT g.revoked AND g.expires_at > clock_timestamp()",
				s.grant, scope, s.actor.ID.String()).
			Where("m.capability = ? AND m.current_release_id IS NOT NULL", "chat").
			Order("m.code").
			Scan(&releases).Error; err != nil {
			return err
		}
		for _, r := range releases {
			m, err := loadChatPreview(tx, r.ID, s.approvedSDK)
			if errors.Is(err, domain.ErrUnavailable) {
				continue
			}
			if err != nil {
				return err
			}
			result = append(result, m)
		}
		var rows []struct{ Document platformdb.JSONB }
		if err := tx.Table("ai.model_current AS m").
			Select("m.document").
			Joins("JOIN ai.integration_grant g ON g.model_ids @> jsonb_build_array(m.id::text)").
			Where("g.id = ? AND g.scope_id = ? AND g.actor->>'ID' = ? AND m.enabled AND NOT m.draft",
				s.grant, scope, s.actor.ID.String()).
			Where("NOT EXISTS (SELECT 1 FROM ai.logical_model l WHERE l.code = m.name AND l.capability IN ('chat','image','video','audio'))").
			Where("NOT g.revoked AND g.expires_at > clock_timestamp()").
			Order("m.name, m.id").
			Scan(&rows).Error; err != nil {
			return err
		}
		for _, row := range rows {
			var m domain.Model
			if json.Unmarshal(row.Document, &m) != nil {
				return domain.ErrInvalid
			}
			result = append(result, m)
		}
		return nil
	})
	return result, err
}

// Reserve the logical name even when a publication is paused or expires.
func publishedModel(tx *gorm.DB, name string) (domain.Model, bool, error) {
	return publishedWithApproval(tx, name, false)
}

func publishedWithApproval(tx *gorm.DB, name string, approved bool) (domain.Model, bool, error) {
	var current struct{ ID uuid.UUID }
	q := tx.Table("ai.logical_model").
		Select("current_release_id AS id").
		Where("code = ? AND capability IN ?", name, []string{"chat", "image", "video", "audio"}).
		Scan(&current)
	if q.Error != nil || q.RowsAffected == 0 {
		return domain.Model{}, false, q.Error
	}
	if current.ID == uuid.Nil {
		return domain.Model{}, true, domain.ErrUnavailable
	}
	model, err := loadChatPreview(tx, current.ID, approved)
	return model, true, err
}
