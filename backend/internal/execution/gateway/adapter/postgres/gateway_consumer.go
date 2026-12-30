package postgres

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// RegisterConsumer issues one integration credential for the administrator's own creation scope.
type RegisterConsumer struct {
	GroupCode    string     `json:"group_code,omitempty"`
	Name         string     `json:"name"`
	OperationKey uuid.UUID  `json:"operation_key"`
	ModelID      uuid.UUID  `json:"model_id"`
	ProjectID    *uuid.UUID `json:"project_id,omitempty"`
	Budget       int64      `json:"budget"`
	Seconds      int        `json:"seconds"`
}

// GatewayConsumer describes a grant. No token hash or service credentials are returned.
type GatewayConsumer struct {
	ApplicationID uuid.UUID `json:"application_id"`

	RPMLimit     int       `json:"rpm_limit,omitempty" gorm:"column:rpm_limit"`
	TrafficClass string    `json:"traffic_class"`
	GrantID      uuid.UUID `json:"grant_id"`
	Name         string    `json:"name"`
	ModelID      uuid.UUID `json:"model_id"`

	ModelCode string     `json:"model_code"`
	ScopeID   uuid.UUID  `json:"scope_id"`
	ProjectID *uuid.UUID `json:"project_id,omitempty"`
	ActorID   uuid.UUID  `json:"actor_id"`
	CreatedAt time.Time  `json:"created_at"`
	ExpiresAt time.Time  `json:"expires_at"`
	Budget    int64      `json:"budget"`
	Held      int64      `json:"held"`
	Spent     int64      `json:"spent"`
	State     string     `json:"state"`
}

// IssuedConsumer contains the one-time token. A retried command never reissues it.
type IssuedConsumer struct {
	GrantID   uuid.UUID `json:"grant_id"`
	Token     string    `json:"token"`
	ExpiresIn int       `json:"expires_in"`
}

type registeredConsumer struct {
	ApplicationID uuid.UUID
	GrantID       uuid.UUID `gorm:"column:grant_id;primaryKey"`
	OperationKey  uuid.UUID
	Name          string
	ModelID       *uuid.UUID
	GroupCode     *string

	ProjectID *uuid.UUID
}

func (registeredConsumer) TableName() string { return "ai.gateway_consumer" }

// RegisterConsumer reuses the integration budget, expiry, revocation and
// session checks in the same transaction as the service binding.
func (s *Store) RegisterConsumer(ctx context.Context, in RegisterConsumer) (IssuedConsumer, error) {
	var result IssuedConsumer
	in.Name = strings.TrimSpace(in.Name)
	if in.OperationKey == uuid.Nil || (in.ModelID == uuid.Nil) == (in.GroupCode == "") || in.Name == "" || utf8.RuneCountInString(in.Name) > 64 || strings.IndexFunc(in.Name, unicode.IsControl) >= 0 || in.Budget < 1 || in.Budget > 92233720368547 || in.Seconds < 60 || in.Seconds > 3600 {
		return result, domain.ErrInvalid
	}
	scope, project := s.actor.ScopeID, uuid.Nil
	if in.ProjectID != nil {
		project = *in.ProjectID
		if project == uuid.Nil {
			return result, domain.ErrInvalid
		}
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, scope, uuid.Nil, true); err != nil {
			return err
		}
		if err := s.check(ctx, tx, scope, project, false); err != nil {
			return err
		}
		ids := []uuid.UUID{in.ModelID}
		var modelID *uuid.UUID
		var group *string
		if in.GroupCode != "" {
			group = &in.GroupCode
			var g RoutingGroup
			r := tx.Where("code=? AND enabled", in.GroupCode).Limit(1).Find(&g)
			if r.Error != nil {
				return r.Error
			}
			if r.RowsAffected != 1 {
				return domain.ErrConflict
			}
			var options []groupOption
			if err := tx.Table("ai.logical_model").Select("id,code,1 AS slots").Where("enabled AND archived_at IS NULL AND capability='chat' AND current_release_id IS NOT NULL").Order("id").Scan(&options).Error; err != nil {
				return err
			}
			ids = nil
			for _, o := range g.order(options, "") {
				ids = append(ids, o.ID)
			}
			if len(ids) == 0 || len(ids) > 32 {
				return domain.ErrInvalid
			}
			sort.Slice(ids, func(i, j int) bool { return ids[i].String() < ids[j].String() })
		} else {
			modelID = &in.ModelID
		}
		for _, id := range ids {
			release, err := serviceBinding(tx, id, true)
			if err != nil {
				return err
			}
			model, err := loadChatPreview(tx, release, true)
			if err != nil {
				return err
			}
			if model.Protocol != "chat" || model.Release == nil || model.ID != id || model.Release.ID != release {
				return domain.ErrInvalid
			}
		}
		scoped := *s
		scoped.db = tx
		token, err := scoped.IssueGrant(ctx, scope, ids, in.Budget, in.Seconds)
		if err != nil {
			return err
		}
		grant, err := ResolveGrant(ctx, tx, token)
		if err != nil {
			return err
		}
		app := gatewayApplication{ID: uuid.New(), ScopeID: scope, Name: in.Name}
		if err := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "scope_id"}, {Name: "name"}}, DoNothing: true}).Create(&app).Error; err != nil {
			return err
		}
		var owner gatewayApplication
		if err := tx.Where("scope_id=? AND name=?", scope, in.Name).Take(&owner).Error; err != nil {
			return err
		}
		binding := registeredConsumer{ApplicationID: owner.ID, GrantID: grant.ID, OperationKey: in.OperationKey, Name: in.Name, ModelID: modelID, GroupCode: group, ProjectID: in.ProjectID}
		q := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&binding)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrConflict
		}
		result = IssuedConsumer{GrantID: grant.ID, Token: token, ExpiresIn: in.Seconds}
		return nil
	})
	if err != nil {
		return IssuedConsumer{}, err
	}
	return result, nil
}

// GatewayConsumers shows the authorized service and budget usage independently from
// whether a channel has recently responded to a probe.
func (s *Store) GatewayConsumers(ctx context.Context, model uuid.UUID) ([]GatewayConsumer, error) {
	result := []GatewayConsumer{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		q := tx.Table("ai.gateway_consumer c").Select(clientProtectionColumns+`,c.grant_id,c.name,c.model_id,coalesce(c.group_code,m.code) model_code,
   g.scope_id,c.project_id,(g.actor->>'ID')::uuid AS actor_id,g.created_at,g.expires_at,b.limit_credits budget,b.held,b.spent,
   CASE WHEN g.revoked THEN 'revoked' WHEN g.expires_at<=clock_timestamp() THEN 'expired'
     WHEN c.group_code IS NOT NULL AND NOT rg.enabled THEN 'retired'
     WHEN c.model_id IS NOT NULL AND (NOT m.enabled OR m.current_release_id IS NULL OR m.archived_at IS NOT NULL) THEN 'retired'
     WHEN b.spent+b.held>=b.limit_credits THEN 'exhausted' ELSE 'active' END state`).
			Joins("JOIN ai.integration_grant g ON c.grant_id=g.id").
			Joins("LEFT JOIN ai.routing_group rg ON rg.code=c.group_code LEFT JOIN ai.logical_model m ON m.id=c.model_id JOIN ai.budget b ON b.scope_id=g.scope_id AND b.id=g.id").Joins(clientProtectionJoin).Where("g.scope_id=?", s.actor.ScopeID)
		if model != uuid.Nil {
			q = q.Where("g.model_ids @> jsonb_build_array(?::text)", model)
		}
		return q.Order("g.created_at DESC,c.grant_id").Limit(200).Scan(&result).Error
	})
	return result, err
}

// RevokeConsumer closes admission only. In-flight evidence remains recoverable.
func (s *Store) RevokeConsumer(ctx context.Context, id uuid.UUID) error {
	if id == uuid.Nil {
		return domain.ErrInvalid
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		exists := tx.Model(&registeredConsumer{}).Select("grant_id").Where("grant_id=?", id)
		q := tx.Table("ai.integration_grant").Where("id IN (?) AND scope_id=?", exists, s.actor.ScopeID).Update("revoked", true)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrForbidden
		}
		return nil
	})
}

// ResolveConsumer is only available to the authenticated gateway callback.
// An ordinary developer grant cannot enter the registered service interface.
func ResolveConsumer(ctx context.Context, db *gorm.DB, token string, auth Authority) (Integration, error) {
	if len(token) < 32 || len(token) > 100 || auth == nil {
		return Integration{}, domain.ErrForbidden
	}
	var out Integration
	err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row struct {
			GroupCode     string
			ApplicationID uuid.UUID

			RPMLimit                             int `gorm:"column:rpm_limit"`
			TrafficClass                         string
			GrantID, ScopeID, ProjectID, ModelID uuid.UUID
			Actor                                platformdb.JSONB
		}
		q := tx.Table("ai.gateway_consumer c").Select(clientProtectionColumns+",c.grant_id,c.project_id,c.model_id,c.group_code,g.scope_id,g.actor").Joins(clientProtectionJoin).
			Joins("JOIN ai.integration_grant g ON c.grant_id=g.id").
			Where("g.token_hash=? AND NOT g.revoked AND g.expires_at>clock_timestamp() AND (c.group_code IS NOT NULL OR g.model_ids @> jsonb_build_array(c.model_id::text))", domain.Digest([]byte(token))).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 || json.Unmarshal(row.Actor, &out.Actor) != nil {
			return domain.ErrForbidden
		}
		out.GroupCode = row.GroupCode
		out.ID, out.Scope, out.Project, out.ModelID = row.GrantID, row.ScopeID, row.ProjectID, row.ModelID
		out.ApplicationID, out.RPMLimit, out.TrafficClass = row.ApplicationID, row.RPMLimit, row.TrafficClass
		return auth(ctx, tx, out.Actor, out.Scope, out.Project, false)
	})
	if err != nil {
		return Integration{}, err
	}
	return out, nil
}
