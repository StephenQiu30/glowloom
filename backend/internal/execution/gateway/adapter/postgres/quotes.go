package postgres

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// Quote is a frozen user decision, never a reservation or permission to send.
type Quote struct {
	ID        uuid.UUID   `json:"operation_id"`
	Credits   int64       `json:"credits"`
	Available int64       `json:"available"`
	Expires   time.Time   `json:"expires_at"`
	Call      domain.Call `json:"-"`
}

// Serialize a native confirmation with a concurrent preview before any wallet lock.
func lockQuoteKey(tx *gorm.DB, call domain.Call) error {
	return tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", call.Scope.String()+"/"+call.Key).Error
}

// Quote freezes a validated contract without reserving any money.
func (s *Store) Quote(ctx context.Context, call domain.Call) (Quote, error) {
	var result Quote
	prepared, err := application.Prepare(call.Model, call.Actor, call.Scope, call.Project, call.Run, call.Key, call.Origin, call.Raw)
	if call.Actor != s.actor.ID || err != nil || prepared.Hash != call.Hash || prepared.TextQuote != call.TextQuote || prepared.Limit != call.Limit || prepared.EstimatedVideoTokens != call.EstimatedVideoTokens {
		return result, domain.ErrInvalid
	}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, call.Scope, call.Project, false); err != nil {
			return err
		}
		grantExpiry, err := s.checkGrant(tx, call)
		if err != nil {
			return err
		}
		if err := lockQuoteKey(tx, call); err != nil {
			return err
		}
		var prior struct {
			ID        uuid.UUID
			InputHash string
			Contract  []byte
			ExpiresAt time.Time
		}
		r := tx.Raw("SELECT id,input_hash,contract,expires_at FROM ai.quote WHERE scope_id=? AND idempotency_key=?", call.Scope, call.Key).Scan(&prior)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 1 {
			if prior.InputHash != call.Hash {
				return domain.ErrConflict
			}
			var original domain.Call
			if json.Unmarshal(prior.Contract, &original) != nil {
				return domain.ErrInvalid
			}
			result = Quote{ID: prior.ID, Expires: prior.ExpiresAt, Call: original}
		} else {
			if call.Model.Release != nil {
				if _, err := reviewedTextRoute(tx, call, planPreview); err != nil {
					return err
				}
			} else if err := checkCallSale(tx, call, call.Origin == application.OnboardingOrigin, false); err != nil {
				return err
			}
			if call.Model.Protocol == "media" && call.Origin != application.OnboardingOrigin {
				scoped := *s
				scoped.db = tx
				estimate, err := scoped.PreviewMediaCredits(ctx, call)
				if err != nil {
					return err
				}
				call.MediaEstimate = &estimate
			}
			raw, _ := json.Marshal(call)
			expires := time.Now().Add(15 * time.Minute)
			if release := call.Model.Release; release != nil {
				// A new attempt must still have its whole dispatch window
				// within the approved tariff, route and model lifetime.
				for _, end := range []time.Time{grantExpiry, release.ValidUntil.Add(-call.Model.DispatchWindow())} {
					if end.Before(expires) {
						expires = end
					}
				}
				if !expires.After(time.Now()) {
					return domain.ErrUnavailable
				}
			}
			if err := tx.Exec("INSERT INTO ai.quote(id,scope_id,actor_id,idempotency_key,input_hash,contract,expires_at) VALUES(?,?,?,?,?,?::jsonb,?)", call.ID, call.Scope, call.Actor, call.Key, call.Hash, string(raw), expires).Error; err != nil {
				return err
			}
			result = Quote{ID: call.ID, Expires: expires, Call: call}
		}
		credits, err := result.Call.ReservationCredits()
		if err != nil {
			return err
		}
		result.Credits = credits
		result.Available, err = AvailableCredits(ctx, tx, call.Scope)
		return err
	})
	return result, err
}

// AvailableCredits returns the payer's current balance without creating a hold.
func AvailableCredits(ctx context.Context, tx *gorm.DB, scopeID uuid.UUID) (int64, error) {
	var available int64
	err := tx.WithContext(ctx).Raw("SELECT COALESCE((SELECT available FROM ai.account WHERE scope_id = ?), 0)", scopeID).Row().Scan(&available)
	return available, err
}

// ReadQuoteModel returns the frozen model of a quote already authorized by the caller.
func ReadQuoteModel(ctx context.Context, tx *gorm.DB, id uuid.UUID) (domain.Model, error) {
	var raw []byte
	if err := tx.WithContext(ctx).Table("ai.quote").Select("contract->'Model'").
		Where("id = ?", id).Row().Scan(&raw); err != nil {
		return domain.Model{}, err
	}
	var model domain.Model
	if err := json.Unmarshal(raw, &model); err != nil {
		return domain.Model{}, domain.ErrInvalid
	}
	return model, nil
}

// ReadQuoteInputHash returns the input digest of a quote already authorized by the caller.
func ReadQuoteInputHash(ctx context.Context, tx *gorm.DB, id uuid.UUID) (string, error) {
	var hash string
	err := tx.WithContext(ctx).Table("ai.quote").Select("input_hash").Where("id = ?", id).Row().Scan(&hash)
	return hash, err
}

// ReadRunQuoteInputs returns only inputs frozen for the requesting actor and Run.
func ReadRunQuoteInputs(ctx context.Context, tx *gorm.DB, scopeID, actorID, runID uuid.UUID, ids []uuid.UUID) ([]domain.MediaInput, error) {
	var rows []struct{ Input []byte }
	if err := tx.WithContext(ctx).Table("ai.quote").
		Select("contract->'Raw' AS input").
		Where("id IN ? AND actor_id = ? AND scope_id = ? AND contract->>'Run' = ?", ids, actorID, scopeID, runID.String()).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	inputs := make([]domain.MediaInput, len(rows))
	for i, row := range rows {
		if err := json.Unmarshal(row.Input, &inputs[i]); err != nil {
			return nil, err
		}
	}
	return inputs, nil
}

// LoadQuote verifies the original payer and scope; a confirmed replay can outlive expiry.
func (s *Store) LoadQuote(ctx context.Context, scope, id uuid.UUID) (domain.Call, error) {
	var result domain.Call
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row struct {
			ActorID   uuid.UUID
			Contract  []byte
			ExpiresAt time.Time
		}
		r := tx.Raw("SELECT actor_id,contract,expires_at FROM ai.quote WHERE scope_id=? AND id=?", scope, id).Scan(&row)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 || row.ActorID != s.actor.ID || json.Unmarshal(row.Contract, &result) != nil {
			return domain.ErrForbidden
		}
		if err := s.check(ctx, tx, scope, result.Project, false); err != nil {
			return err
		}
		if row.ExpiresAt.Before(time.Now()) {
			var n int64
			if err := tx.Raw("SELECT count(*) FROM ai.request WHERE id=?", id).Scan(&n).Error; err != nil {
				return err
			}
			if n == 0 {
				return domain.ErrInvalid
			}
		}
		result.Deadline = time.Now().Add(result.Model.DispatchWindow())
		return nil
	})
	return result, err
}

// RecoverReceipts repairs only persisted known outcomes; it never buys a model call.
func (s *Store) RecoverReceipts(ctx context.Context, limit int) error {
	if limit < 1 || limit > 100 {
		return domain.ErrInvalid
	}
	var ids []uuid.UUID
	if err := s.db.WithContext(ctx).Raw("SELECT id FROM ai.request WHERE state='received' ORDER BY updated_at,id LIMIT ?", limit).Scan(&ids).Error; err != nil {
		return err
	}
	for _, id := range ids {
		if _, err := s.Settle(ctx, id); err != nil {
			return err
		}
	}
	return nil
}

// ReadStoredQuoteContract loads an already authorized frozen quote for display,
// including after the quote is no longer valid for execution.
func ReadStoredQuoteContract(ctx context.Context, tx *gorm.DB, scope, id uuid.UUID) ([]byte, error) {
	var row struct{ Contract []byte }
	err := tx.WithContext(ctx).Table("ai.quote").Select("contract").Where("scope_id = ? AND id = ?", scope, id).
		Find(&row).Error
	return row.Contract, err
}
