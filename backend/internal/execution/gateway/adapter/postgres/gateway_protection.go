package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

type gatewayApplication struct {
	ID      uuid.UUID `gorm:"primaryKey"`
	ScopeID uuid.UUID
	Name    string
}

func (gatewayApplication) TableName() string { return "ai.gateway_application" }

const clientProtectionColumns = `c.application_id,coalesce(p.traffic_class,'interactive') AS traffic_class,coalesce(p.rpm_limit,0) AS rpm_limit`
const clientProtectionJoin = `LEFT JOIN ai.gateway_protection p ON p.application_id=c.application_id`

// ConfigureProtection describes the application-wide limits. The gateway
// controls the window, shared counter and maximum permitted rate.
type ConfigureProtection struct {
	ApplicationID uuid.UUID `json:"application_id"`
	RPMLimit      int       `json:"rpm_limit"`
	TrafficClass  string    `json:"traffic_class"`
}

// ApplicationLimits holds the effective settings shared by all tokens of the application.
type ApplicationLimits struct {
	ApplicationID uuid.UUID `json:"application_id" gorm:"primaryKey"`
	RPMLimit      int       `json:"rpm_limit" gorm:"column:rpm_limit"`
	TrafficClass  string    `json:"traffic_class"`
	ActorID       uuid.UUID `json:"actor_id"`
	UpdatedAt     time.Time `json:"updated_at"`
}

// TableName binds the settings to the application directory.
func (ApplicationLimits) TableName() string { return "ai.gateway_protection" }

// ProtectionImpact describes current limits and the grants sharing them.
type ProtectionImpact struct {
	Name         string `json:"name"`
	ActiveGrants int64  `json:"active_grants"`
	Services     int64  `json:"services"`
	RPMLimit     int    `json:"rpm_limit" gorm:"column:rpm_limit"`
	TrafficClass string `json:"traffic_class"`
}

func (s *Store) applicationImpact(tx *gorm.DB, application uuid.UUID) (ProtectionImpact, error) {
	var out ProtectionImpact
	q := tx.Where("scope_id=? AND id=?", s.actor.ScopeID, application)
	var app gatewayApplication
	if err := q.Take(&app).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return out, domain.ErrForbidden
		}
		return out, err
	}
	if err := tx.Table("ai.gateway_consumer AS c").
		Select("count(*) AS active_grants,count(DISTINCT coalesce(c.group_code,c.model_id::text)) AS services").
		Joins("JOIN ai.integration_grant g ON g.id=c.grant_id AND g.scope_id=?", app.ScopeID).
		Where("c.application_id=? AND NOT g.revoked AND g.expires_at>clock_timestamp()", app.ID).
		Scan(&out).Error; err != nil {
		return out, err
	}
	out.Name = app.Name
	var limits ApplicationLimits
	if err := tx.Where("application_id=?", app.ID).Limit(1).Find(&limits).Error; err != nil {
		return out, err
	}
	out.RPMLimit, out.TrafficClass = limits.RPMLimit, limits.TrafficClass
	if out.TrafficClass == "" {
		out.TrafficClass = "interactive"
	}
	return out, nil
}

// ApplicationProtection reads the effect of changing one client's limits.
// Reading this projection does not reserve slots, create counters or probe upstreams.
func (s *Store) ApplicationProtection(ctx context.Context, id uuid.UUID) (ProtectionImpact, error) {
	var out ProtectionImpact
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		var err error
		out, err = s.applicationImpact(tx, id)
		return err
	})
	return out, err
}

// SaveProtection replaces the current limit without changing the Redis key,
// so an edit cannot restart the current window.
func (s *Store) SaveProtection(ctx context.Context, in ConfigureProtection, ceiling int) (ApplicationLimits, error) {
	var out ApplicationLimits
	if in.ApplicationID == uuid.Nil || in.RPMLimit < 1 || in.RPMLimit > ceiling || ceiling > 1000000 ||
		(in.TrafficClass != "interactive" && in.TrafficClass != "batch") {
		return out, domain.ErrInvalid
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		var app gatewayApplication
		if err := tx.Where("scope_id=? AND id=?", s.actor.ScopeID, in.ApplicationID).Take(&app).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return domain.ErrForbidden
			}
			return err
		}
		out = ApplicationLimits{ApplicationID: app.ID, ActorID: s.actor.ID, RPMLimit: in.RPMLimit, TrafficClass: in.TrafficClass}
		return tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "application_id"}},
			DoUpdates: clause.AssignmentColumns([]string{"rpm_limit", "traffic_class", "actor_id", "updated_at"}),
		}).Create(&out).Error
	})
	if err != nil {
		return ApplicationLimits{}, err
	}
	return out, nil
}
