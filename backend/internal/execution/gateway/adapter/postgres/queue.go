package postgres

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// ExecutionKind is owned by the Go Execution provider worker.
const ExecutionKind = "ai.execute"

// Queue atomically freezes funds and a route, then exposes only an identifier to Go Execution.
func (s *Store) Queue(ctx context.Context, call domain.Call) (domain.Record, error) {
	var out domain.Record
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		inner := *s
		inner.db = tx
		d, err := inner.Admit(ctx, call)
		if err != nil {
			return err
		}
		out = d.Record
		if !d.Send {
			return nil
		}
		if err := tx.Exec("UPDATE ai.attempt SET state='ready' WHERE id=? AND state='sending'", d.Attempt).Error; err != nil {
			return err
		}
		proof := json.RawMessage(`{}`)
		if s.workerPermit != nil {
			proof, err = s.workerPermit(ctx, tx, call)
			if err != nil {
				return err
			}
		}
		if err := tx.Exec("INSERT INTO ai.job(request_id,actor,worker_proof) VALUES(?,?::jsonb,?::jsonb) ON CONFLICT DO NOTHING", call.ID, string(mustJSON(s.actor)), string(proof)).Error; err != nil {
			return err
		}
		return taskruntime.Enqueue(ctx, tx, ExecutionKind, call.ID.String(), time.Now())
	})
	return out, err
}

// ClaimQueued consumes the persisted send permission once; lost leases never reopen it.
func (s *Store) ClaimQueued(ctx context.Context, call domain.Call) (application.Dispatch, error) {
	var out application.Dispatch
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := verifyCallIdentity(tx, call); err != nil {
			return err
		}
		if err := s.check(ctx, tx, call.Scope, call.Project, false); err != nil {
			return err
		}
		if err := tx.Exec("SELECT id FROM ai.request WHERE id=? FOR UPDATE", call.ID).Error; err != nil {
			return err
		}
		record, err := scanRecord(tx, call.ID)
		if err != nil {
			return err
		}
		out = application.Dispatch{OrgID: s.actor.OrgID, Call: call, Record: record}
		if record.State != "sending" {
			return nil
		}
		var a struct {
			ID       uuid.UUID
			Contract []byte
			State    string
		}
		q := tx.Raw(`SELECT a.id,a.contract,a.state FROM ai.attempt a WHERE a.request_id=? ORDER BY a.number DESC LIMIT 1 FOR UPDATE`, call.ID).Scan(&a)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrConflict
		}
		out.Attempt = a.ID
		if a.State != "ready" {
			return nil
		}
		if json.Unmarshal(a.Contract, &out.Route) != nil {
			return domain.ErrInvalid
		}
		if record.ReleaseID != uuid.Nil {
			if call.Model.Release == nil || record.ReleaseID != call.Model.Release.ID {
				return domain.ErrConflict
			}
			reviewed, err := reviewedRoute(tx, call, planAdmission)
			if err != nil {
				return err
			}
			if reviewed.ID != out.Route.ID || reviewed.Credential != out.Route.Credential || reviewed.KeyID != out.Route.KeyID {
				return domain.ErrUnavailable
			}
			out.Route.Ciphertext = reviewed.Ciphertext
			out.Route.MaxConcurrency, out.Route.RPMLimit = reviewed.MaxConcurrency, reviewed.RPMLimit
		} else if err := originalCredential(tx, &out.Route, false, true); err != nil {
			return err
		}
		if err := tx.Exec("UPDATE ai.attempt SET state='sending',claimed_at=clock_timestamp() WHERE id=?", a.ID).Error; err != nil {
			return err
		}
		out.Send = true
		if call.Deadline.Before(time.Now()) {
			return domain.ErrUnavailable
		}
		return nil
	})
	return out, err
}

// CancelQueued can release only a request whose durable send claim was never consumed.
func (s *Store) CancelQueued(ctx context.Context, call domain.Call) (domain.Record, error) {
	var out domain.Record
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := verifyCallIdentity(tx, call); err != nil {
			return err
		}
		if err := s.check(ctx, tx, call.Scope, call.Project, false); err != nil {
			return err
		}
		if err := tx.Exec("SELECT scope_id FROM ai.account WHERE scope_id=? FOR UPDATE", call.Scope).Error; err != nil {
			return err
		}
		if err := tx.Exec("SELECT id FROM ai.request WHERE id=? FOR UPDATE", call.ID).Error; err != nil {
			return err
		}
		var a struct{ ID uuid.UUID }
		q := tx.Raw("SELECT id FROM ai.attempt WHERE request_id=? AND state='ready' FOR UPDATE", call.ID).Scan(&a)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrUnknown
		}
		if err := tx.Exec("UPDATE ai.attempt SET state='sending' WHERE id=?", a.ID).Error; err != nil {
			return err
		}
		inner := *s
		inner.db = tx
		var err error
		out, err = inner.ReleaseNotSent(ctx, application.Dispatch{Call: call, Attempt: a.ID}, nil)
		return err
	})
	return out, err
}
