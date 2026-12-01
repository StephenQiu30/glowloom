package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
)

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
		if e = tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", s.env+"/"+a.audience()+"/"+c.Group).Error; e != nil {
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
		r = tx.Raw("SELECT state,revision,changed_at,owner_id FROM log_center.investigation WHERE environment=? AND audience=? AND fingerprint=? FOR UPDATE", s.env, a.audience(), c.Group).Scan(&current)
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
		if err := tx.Exec(`INSERT INTO log_center.investigation(environment,audience,fingerprint,state,revision,owner_id,changed_at) VALUES(?,?,?,?,?,?,?)
  ON CONFLICT(environment,audience,fingerprint) DO UPDATE SET state=excluded.state,revision=excluded.revision,owner_id=excluded.owner_id,changed_at=excluded.changed_at`, s.env, a.audience(), c.Group, c.State, c.Revision+1, p.ID, s.clock()).Error; err != nil {
			return err
		}
		return tx.Exec("INSERT INTO log_center.action(environment,actor_id,audience,fingerprint,action,revision,observed_from,observed_to,successes,required_successes) VALUES(?,?,?,?,?,?,?,?,?,?)", s.env, p.ID, a.audience(), c.Group, c.State, c.Revision+1, proof.ObservedFrom, proof.ObservedTo, proof.Successes, proof.RequiredSuccesses).Error
	})
}
func (s *Center) recovery(tx *gorm.DB, a access, service, operation, location string, changed time.Time, proof *domain.CenterAction) error {
	now := s.clock()
	var policy struct{ WindowSeconds, MinSuccess int }
	r := tx.Raw("SELECT window_seconds,min_success FROM log_center.recovery_policy WHERE environment=?", s.env).Scan(&policy)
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
	var healthy bool
	if e := tx.Raw("SELECT EXISTS(SELECT 1 FROM log_center.source_health WHERE environment=? AND service=? AND NOT backlog AND checked_at>=? AND healthy_since<=?)", s.env, service, now.Add(-time.Minute), from).Scan(&healthy).Error; e != nil {
		return e
	}
	if !healthy {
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
