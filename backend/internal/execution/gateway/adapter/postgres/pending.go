package postgres

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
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
		if err := lockRequestRow(tx, d.Call.ID); err != nil {
			return err
		}
		var prior string
		q := tx.Table("ai.pending").
			Select("task_id").
			Where("request_id = ?", d.Call.ID).
			Scan(&prior)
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
		var matched struct{ ID uuid.UUID }
		q = tx.Table("ai.attempt AS a").
			Select("a.id").
			Joins("JOIN ai.request r ON r.id = a.request_id").
			Where("a.id = ? AND a.request_id = ? AND a.receipt IS NULL AND r.scope_id = ? AND r.release_id IS NOT DISTINCT FROM ?",
				d.Attempt, d.Call.ID, d.Call.Scope, modelReleaseID(d.Call.Model)).
			Where("(a.state = 'sending' OR (a.state = 'unknown' AND r.state = 'unknown' AND a.release_id IS NOT NULL))").
			Scan(&matched)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrConflict
		}
		if err := tx.Table("ai.pending").Create(map[string]any{
			"request_id": d.Call.ID,
			"attempt_id": d.Attempt,
			"task_id":    receipt.UpstreamID,
			"receipt":    platformdb.MarshalJSONB(receipt, "{}"),
		}).Error; err != nil {
			return err
		}
		if d.Call.Model.Release == nil {
			if err := restoreProbedQuota(tx, d.Attempt); err != nil {
				return err
			}
		}
		if err := tx.Table("ai.attempt").Where("id = ?", d.Attempt).Update("state", "pending").Error; err != nil {
			return err
		}
		if err := tx.Table("ai.request").
			Where("id = ?", d.Call.ID).
			Updates(map[string]any{
				"state":      "pending",
				"updated_at": gorm.Expr("clock_timestamp()"),
			}).Error; err != nil {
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
			Model, Raw              platformdb.JSONB
			Deadline                time.Time
			State                   string
			Attempt                 uuid.UUID
			TaskID                  string
			Route                   platformdb.JSONB
			HasReceipt              bool
		}
		q := tx.Table("ai.request AS r").
			Select(`r.scope_id, r.actor_id, b.org_id, r.project_id, r.run_id, r.contract AS model,
				q.contract->'Raw' AS raw, r.deadline, r.state, p.attempt_id AS attempt, p.task_id,
				a.contract AS route, a.receipt IS NOT NULL AS has_receipt`).
			Joins("JOIN ai.quote q ON q.id = r.id").
			Joins("LEFT JOIN ai.quote_snapshot b ON b.request_id = r.id").
			Joins("JOIN ai.pending p ON p.request_id = r.id").
			Joins("JOIN ai.attempt a ON a.id = p.attempt_id").
			Where("r.id = ?", id).
			Scan(&row)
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
		d.Call = domain.Call{ID: id, Scope: row.ScopeID, Actor: row.ActorID, Deadline: row.Deadline, Raw: json.RawMessage(row.Raw)}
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
	return s.unresolvedMedia(ctx, id, "video.generate")
}

// UnknownImageAttempt identifies a single claimed image request with no
// receipt. This binding is for a read only and carries no send permission.
func (s *Store) UnknownImageAttempt(ctx context.Context, id uuid.UUID) (application.Dispatch, error) {
	return s.unresolvedMedia(ctx, id, "image.generate")
}

func (s *Store) unresolvedMedia(ctx context.Context, id uuid.UUID, capability string) (application.Dispatch, error) {
	var d application.Dispatch
	var rows []struct {
		ScopeID, ActorID, ProjectID, OrgID, Attempt uuid.UUID
		Contract                                    platformdb.JSONB
	}
	q := s.db.WithContext(ctx).Table("ai.request AS r").
		Select("r.scope_id, r.actor_id, r.project_id, q.org_id, a.id AS attempt, r.contract").
		Joins("JOIN ai.attempt a ON a.request_id = r.id AND a.release_id = r.release_id").
		Joins("JOIN ai.quote_snapshot q ON q.request_id = r.id AND q.release_id = r.release_id").
		Where("r.id = ? AND r.state = ? AND a.state = ? AND a.receipt IS NULL", id, "unknown", "unknown").
		Where("r.contract->>'capability' = ?", capability).
		Where("NOT EXISTS (SELECT FROM ai.pending p WHERE p.request_id = r.id)")
	if capability == "image.generate" {
		q = q.Where("a.claimed_at IS NOT NULL AND r.actor_id = ? AND r.scope_id = ?", s.actor.ID, s.actor.ScopeID)
	}
	q = q.Limit(2).Scan(&rows)
	if q.Error != nil || len(rows) == 0 {
		return d, q.Error
	}
	row := rows[0]
	if len(rows) != 1 || json.Unmarshal(row.Contract, &d.Call.Model) != nil || d.Call.Model.Release == nil ||
		(capability == "video.generate" && d.Call.Model.VideoMetering == nil) {
		return d, domain.ErrInvalid
	}
	d.Call.ID, d.Call.Scope, d.Call.Actor, d.Call.Project = id, row.ScopeID, row.ActorID, row.ProjectID
	d.Attempt, d.OrgID = row.Attempt, row.OrgID
	return d, nil
}
