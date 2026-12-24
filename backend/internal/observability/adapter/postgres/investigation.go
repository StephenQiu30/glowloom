package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

type investigationRecord struct {
	Environment string    `gorm:"column:environment"`
	Audience    string    `gorm:"column:audience"`
	Fingerprint string    `gorm:"column:fingerprint"`
	State       string    `gorm:"column:state"`
	Revision    int64     `gorm:"column:revision"`
	OwnerID     uuid.UUID `gorm:"column:owner_id;type:uuid"`
	ChangedAt   time.Time `gorm:"column:changed_at"`
}

func (investigationRecord) TableName() string { return "log_center.investigation" }

// lockInvestigationGroup serializes state transitions for an investigation group
// using a PostgreSQL transaction-scoped advisory lock, which GORM cannot express.
func lockInvestigationGroup(tx *gorm.DB, key string) error {
	return tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", key).Error
}

// Change serializes group transitions and records the evidence for recovery.
func (s *Center) Change(ctx context.Context, p identity.Principal, c domain.CenterCommand) error {
	if !c.Valid() {
		return domain.ErrInvalidFilter
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, e := s.authorize(ctx, tx, p)
		if e != nil {
			return e
		}
		if a.Role != "oncall" && a.Role != "platform" {
			return identity.ErrForbidden
		}
		if e = lockInvestigationGroup(tx, s.env+"/"+a.audience()+"/"+c.Group); e != nil {
			return e
		}
		var last struct {
			Service, Operation, Location string
			OccurredAt                   time.Time
		}
		r := s.visible(tx, a).Where(fingerprint+"=? AND e.outcome IN ('error','timeout','unknown') AND e.occurred_at>=?", c.Group, s.clock().Add(-domain.Retention)).Select("e.service,e.operation,e.location,e.occurred_at").Order("e.occurred_at DESC").Limit(1).Scan(&last)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrNotFound
		}
		var current struct {
			State     string
			Revision  int64
			ChangedAt time.Time
			OwnerID   uuid.UUID
		}
		r = tx.Model(&investigationRecord{}).
			Select("state, revision, changed_at, owner_id").
			Where("environment = ? AND audience = ? AND fingerprint = ?", s.env, a.audience(), c.Group).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&current)
		if r.Error != nil {
			return r.Error
		}
		if c.Revision != current.Revision {
			return domain.ErrConflict
		}
		var proof domain.CenterAction
		switch c.State {
		case "investigating":
			canClaim := current.State == "" || current.State == "verifying" || current.State == "resolved" && last.OccurredAt.After(current.ChangedAt)
			if !canClaim {
				return domain.ErrConflict
			}
		case "verifying":
			if current.State != "investigating" {
				return domain.ErrConflict
			}
		case "resolved":
			if s.mode == "off" || current.State != "verifying" || last.OccurredAt.After(current.ChangedAt) {
				return domain.ErrConflict
			}
			if err := s.recovery(tx, a, last.Service, last.Operation, last.Location, current.ChangedAt, &proof); err != nil {
				return err
			}
		}
		inv := investigationRecord{
			Environment: s.env,
			Audience:    a.audience(),
			Fingerprint: c.Group,
			State:       c.State,
			Revision:    c.Revision + 1,
			OwnerID:     p.ID,
			ChangedAt:   s.clock(),
		}
		if err := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "environment"}, {Name: "audience"}, {Name: "fingerprint"}},
			DoUpdates: clause.AssignmentColumns([]string{"state", "revision", "owner_id", "changed_at"}),
		}).Create(&inv).Error; err != nil {
			return err
		}
		return tx.Create(&actionRecord{
			Environment:       s.env,
			ActorID:           p.ID,
			Audience:          a.audience(),
			Fingerprint:       c.Group,
			Action:            c.State,
			Revision:          c.Revision + 1,
			ObservedFrom:      proof.ObservedFrom,
			ObservedTo:        proof.ObservedTo,
			Successes:         proof.Successes,
			RequiredSuccesses: proof.RequiredSuccesses,
		}).Error
	})
}
func (s *Center) recovery(tx *gorm.DB, a access, service, operation, location string, changed time.Time, proof *domain.CenterAction) error {
	now := s.clock()
	var policy struct{ WindowSeconds, MinSuccess int }
	r := tx.Table("log_center.recovery_policy").
		Select("window_seconds, min_success").
		Where("environment = ?", s.env).
		Scan(&policy)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	from := now.Add(-time.Duration(policy.WindowSeconds) * time.Second)
	if changed.After(from) {
		return domain.ErrConflict
	}
	var marker int
	res := tx.Model(&sourceHealthRecord{}).
		Select("1").
		Where("environment = ? AND service = ? AND NOT backlog AND checked_at >= ? AND healthy_since <= ?",
			s.env, service, now.Add(-time.Minute), from).
		Limit(1).
		Scan(&marker)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return domain.ErrConflict
	}
	var n struct{ Successes, Failures int }
	e := s.visible(tx, a).Where("e.service=? AND e.operation=? AND e.location=? AND e.occurred_at>=? AND e.occurred_at<?", service, operation, location, from, now).Select("count(DISTINCT " + sample + ") FILTER(WHERE outcome='ok') successes,count(*) FILTER(WHERE outcome IN ('unknown','timeout','error','pending')) failures").Scan(&n).Error
	if e != nil {
		return e
	}
	if n.Failures != 0 || n.Successes < policy.MinSuccess {
		return domain.ErrConflict
	}
	if service == "gateway" && (operation == "provider.receipt" || operation == "provider.video_receipt") {
		accepted := "provider.accepted"
		if operation == "provider.video_receipt" {
			accepted = "provider.video_accepted"
		}
		pending := tx.Table("log_center.source_fact AS accepted").Where("accepted.operation=? AND accepted.occurred_at<=?", accepted, now)
		if a.ScopeID != "" {
			pending = pending.Where("accepted.scope_id=?", a.ScopeID)
		}
		var open int64
		err := pending.Where("NOT EXISTS (SELECT 1 FROM log_center.source_fact r WHERE r.attempt_id=accepted.attempt_id AND r.operation IN (?, 'provider.reconciled') AND r.outcome IN ('ok','error','info'))", operation).Limit(1).Select("1").Scan(&open).Error
		if err != nil {
			return err
		}
		if open != 0 {
			return domain.ErrConflict
		}
	}
	proof.ObservedFrom = &from
	proof.ObservedTo = &now
	proof.Successes = &n.Successes
	proof.RequiredSuccesses = &policy.MinSuccess
	return nil
}
