package postgres

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// Integration identifies a session-backed, scoped SDK grant with a total budget.
type Integration struct {
	GroupCode                   string
	ApplicationID               uuid.UUID
	RPMLimit                    int `gorm:"column:rpm_limit"`
	TrafficClass                string
	ID, Scope, Project, ModelID uuid.UUID
	Actor                       identity.Principal
}

// WithGrant restricts admission to the exact scoped integration grant.
func (s *Store) WithGrant(id uuid.UUID) *Store { bound := *s; bound.grant = id; return &bound }

// IssueGrant creates no funds and returns its secret only once.
func (s *Store) IssueGrant(ctx context.Context, scope uuid.UUID, models []uuid.UUID, limit int64, seconds int) (string, error) {
	if len(models) < 1 || len(models) > 32 || limit < 0 || seconds < 60 || seconds > 3600 {
		return "", domain.ErrInvalid
	}
	var bytes [32]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return "", err
	}
	token := base64.RawURLEncoding.EncodeToString(bytes[:])
	hash := domain.Digest([]byte(token))
	id := uuid.New()
	actor, _ := json.Marshal(s.actor)
	raw, _ := json.Marshal(models)
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, scope, uuid.Nil, false); err != nil {
			return err
		}
		if err := ensureAccount(tx, scope); err != nil {
			return err
		}
		if err := tx.Table("ai.budget").Create(map[string]any{
			"scope_id":      scope,
			"id":            id,
			"limit_credits": limit,
		}).Error; err != nil {
			return err
		}
		return tx.Table("ai.integration_grant").Create(map[string]any{
			"id":         id,
			"token_hash": hash,
			"scope_id":   scope,
			"actor":      platformdb.JSONB(actor),
			"model_ids":  platformdb.JSONB(raw),
			"expires_at": time.Now().Add(time.Duration(seconds) * time.Second),
		}).Error
	})
	if err != nil {
		return "", err
	}
	return token, nil
}

// ResolveGrant only reads an opaque token hash; all write checks repeat in Admit.
func ResolveGrant(ctx context.Context, db *gorm.DB, token string) (Integration, error) {
	var result Integration
	if len(token) < 32 || len(token) > 100 {
		return result, domain.ErrForbidden
	}
	var row struct {
		ID, ScopeID uuid.UUID
		Actor       platformdb.JSONB
	}
	r := db.WithContext(ctx).Table("ai.integration_grant").
		Select("id, scope_id, actor").
		Where("NOT EXISTS (SELECT 1 FROM ai.gateway_consumer c WHERE c.grant_id=integration_grant.id)").
		Where("token_hash = ? AND NOT revoked AND expires_at > clock_timestamp()", domain.Digest([]byte(token))).
		Scan(&row)
	if r.Error != nil {
		return result, r.Error
	}
	if r.RowsAffected != 1 || json.Unmarshal(row.Actor, &result.Actor) != nil {
		return result, domain.ErrForbidden
	}
	result.ID = row.ID
	result.Scope = row.ScopeID
	return result, nil
}

func (s *Store) checkGrant(tx *gorm.DB, call domain.Call) (time.Time, error) {
	if s.grant == uuid.Nil {
		if call.Model.Release != nil && (call.Project == uuid.Nil || call.Origin == "" || call.Origin == "sdk" || call.Origin == agentGatewayOrigin || call.Origin == application.OnboardingOrigin) {
			return time.Time{}, domain.ErrForbidden
		}
		return time.Time{}, nil
	}
	var expires time.Time
	r := tx.Table("ai.integration_grant").
		Select("expires_at").
		Where("id = ? AND scope_id = ? AND actor->>'ID' = ? AND NOT revoked AND expires_at > clock_timestamp() AND model_ids @> ?::jsonb",
			s.grant, call.Scope, s.actor.ID.String(), platformdb.MarshalJSONB([]uuid.UUID{call.Model.ID}, "[]")).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&expires)
	if r.Error != nil {
		return time.Time{}, r.Error
	}
	if r.RowsAffected != 1 || call.Run != s.grant || call.Origin != "sdk" {
		return time.Time{}, domain.ErrForbidden
	}
	return expires, nil
}
