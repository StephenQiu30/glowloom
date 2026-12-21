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

// SavePending durably remembers supplier acceptance before permitting any status query.
func (s *Store) SavePending(ctx context.Context, d application.Dispatch, receipt domain.Receipt) (domain.Record, error) {
	var out domain.Record
	if d.Call.Model.Release != nil && (receipt.AgentDispatchID != d.Call.ID.String() || receipt.AgentAttemptID != d.Attempt.String() || d.Call.Model.VideoMetering == nil) {
		return out, domain.ErrConflict
	}
	if !receipt.Pending || receipt.UpstreamID == "" || len(receipt.UpstreamID) > 256 || d.Call.Model.Protocol != "media" {
		return out, domain.ErrInvalid
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT id FROM ai.request WHERE id=? FOR UPDATE", d.Call.ID).Error; err != nil {
			return err
		}
		var prior string
		q := tx.Raw("SELECT task_id FROM ai.pending WHERE request_id=?", d.Call.ID).Scan(&prior)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected > 0 {
			if prior != receipt.UpstreamID {
				return domain.ErrConflict
			}
			var err error
			out, err = scanRecord(tx, d.Call.ID)
			return err
		}
		q = tx.Exec(`INSERT INTO ai.pending(request_id,attempt_id,task_id,receipt)
    SELECT a.request_id,a.id,?,?::jsonb FROM ai.attempt a JOIN ai.request r ON r.id=a.request_id
    WHERE a.id=? AND a.request_id=? AND a.receipt IS NULL AND r.scope_id=? AND r.release_id IS NOT DISTINCT FROM ?
      AND (a.state='sending' OR (a.state='unknown' AND r.state='unknown' AND a.release_id IS NOT NULL))`,
			receipt.UpstreamID, string(mustJSON(receipt)), d.Attempt, d.Call.ID, d.Call.Scope, modelReleaseID(d.Call.Model))
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrConflict
		}
		if d.Call.Model.Release == nil {
			if err := restoreProbedQuota(tx, d.Attempt); err != nil {
				return err
			}
		}
		if err := tx.Exec("UPDATE ai.attempt SET state='pending' WHERE id=?", d.Attempt).Error; err != nil {
			return err
		}
		if err := tx.Exec("UPDATE ai.request SET state='pending',updated_at=clock_timestamp() WHERE id=?", d.Call.ID).Error; err != nil {
			return err
		}
		if err := taskruntime.Enqueue(ctx, tx, "ai.poll", d.Call.ID.String(), time.Now().Add(time.Second)); err != nil {
			return err
		}
		var err error
		out, err = scanRecord(tx, d.Call.ID)
		return err
	})
	return out, err
}

// PendingDispatch is a query-only capability bound to the original supplier task and key.
func (s *Store) PendingDispatch(ctx context.Context, id uuid.UUID) (application.Dispatch, error) {
	var d application.Dispatch
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row struct {
			ScopeID, ActorID, OrgID uuid.UUID
			ProjectID, RunID        *uuid.UUID
			Model, Raw              []byte
			Deadline                time.Time
			State                   string
			Attempt                 uuid.UUID
			TaskID                  string
			Route                   []byte
			HasReceipt              bool
		}
		q := tx.Raw(`SELECT r.scope_id,r.actor_id,b.org_id,r.project_id,r.run_id,r.contract AS model,q.contract->'Raw' AS raw,r.deadline,r.state,p.attempt_id AS attempt,p.task_id,a.contract AS route,a.receipt IS NOT NULL AS has_receipt FROM ai.request r JOIN ai.quote q ON q.id=r.id LEFT JOIN ai.quote_snapshot b ON b.request_id=r.id JOIN ai.pending p ON p.request_id=r.id JOIN ai.attempt a ON a.id=p.attempt_id WHERE r.id=?`, id).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrUnavailable
		}
		if err := s.check(ctx, tx, row.ScopeID, uuid.Nil, false); err != nil {
			return err
		}
		d.OrgID = row.OrgID
		d.Call = domain.Call{ID: id, Scope: row.ScopeID, Actor: row.ActorID, Deadline: row.Deadline, Raw: row.Raw}
		if row.ProjectID != nil {
			d.Call.Project = *row.ProjectID
		}
		if row.RunID != nil {
			d.Call.Run = *row.RunID
		}
		if json.Unmarshal(row.Model, &d.Call.Model) != nil || json.Unmarshal(row.Route, &d.Route) != nil {
			return domain.ErrInvalid
		}
		d.Attempt = row.Attempt
		if err := originalCredential(tx, &d.Route, d.Call.Model.Release != nil, false); err != nil {
			return err
		}
		d.PollTask = row.TaskID
		d.Send = !row.HasReceipt && (row.State == "pending" || row.State == "unknown")
		var err error
		d.Record, err = scanRecord(tx, id)
		return err
	})
	return d, err
}

// MissingVideoTask returns only enough information for the recovery worker
// to read the original Agent order. It never grants send rights or loads keys.
func (s *Store) MissingVideoTask(ctx context.Context, id uuid.UUID) (application.Dispatch, error) {
	var d application.Dispatch
	var row struct {
		ScopeID, ActorID, ProjectID, OrgID, Attempt uuid.UUID
		Contract                                    []byte
	}
	q := s.db.WithContext(ctx).Raw(`SELECT r.scope_id,r.actor_id,r.project_id,q.org_id,a.id AS attempt,r.contract
 FROM ai.request r JOIN ai.attempt a ON a.request_id=r.id AND a.release_id=r.release_id
 JOIN ai.quote_snapshot q ON q.request_id=r.id AND q.release_id=r.release_id
 WHERE r.id=? AND r.state='unknown' AND a.state='unknown' AND a.receipt IS NULL
 AND r.contract->>'capability'='video.generate'
 AND NOT EXISTS (SELECT FROM ai.pending p WHERE p.request_id=r.id)`, id).Scan(&row)
	if q.Error != nil || q.RowsAffected == 0 {
		return d, q.Error
	}
	if q.RowsAffected != 1 || json.Unmarshal(row.Contract, &d.Call.Model) != nil || d.Call.Model.Release == nil || d.Call.Model.VideoMetering == nil {
		return d, domain.ErrInvalid
	}
	d.Call.ID, d.Call.Scope, d.Call.Actor, d.Call.Project = id, row.ScopeID, row.ActorID, row.ProjectID
	d.Attempt, d.OrgID = row.Attempt, row.OrgID
	return d, nil
}
