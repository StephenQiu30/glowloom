package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	task "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/task"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

const copyJobColumns = "request_id,id,org_id,actor_id,execution_actor_id,source_project_id,target_project_id,source_revision,revision,attempt,target_name,status,stage,failure_code,worker_id,started_at,manifest,media_receipt,canvas_receipt,script_receipt,bible_receipt,retryable,needs_reconciliation,cancellation_requested,reconciliation_requested,execution_unconfirmed"

type copyJobRow struct {
	CreateTime                                                             time.Time
	RequestID                                                              string
	ID, OrgID, ActorID, ExecutionActorID, SourceProjectID, TargetProjectID uuid.UUID
	SourceRevision, Revision, Attempt                                      int64
	TargetName, Status, Stage, FailureCode                                 string
	WorkerID                                                               *uuid.UUID
	StartedAt                                                              *time.Time
	Manifest, MediaReceipt, CanvasReceipt                                  platformdb.JSONB
	ScriptReceipt, BibleReceipt                                            platformdb.JSONB
	Retryable, NeedsReconciliation, CancellationRequested                  bool
	ReconciliationRequested, ExecutionUnconfirmed                          bool
}

func (r copyJobRow) job() (domain.ProjectCopyJob, error) {
	j := domain.ProjectCopyJob{RequestID: r.RequestID, ID: r.ID, OrgID: r.OrgID, ActorID: r.ActorID, ExecutionActorID: r.ExecutionActorID, SourceProjectID: r.SourceProjectID, TargetProjectID: r.TargetProjectID, SourceRevision: r.SourceRevision, Revision: r.Revision, Attempt: r.Attempt, TargetName: r.TargetName, Status: r.Status, Stage: r.Stage, FailureCode: r.FailureCode, StartedAt: r.StartedAt, Retryable: r.Retryable, NeedsReconciliation: r.NeedsReconciliation, CancellationRequested: r.CancellationRequested, ReconciliationRequested: r.ReconciliationRequested, ExecutionUnconfirmed: r.ExecutionUnconfirmed}
	if r.WorkerID != nil {
		j.WorkerID = *r.WorkerID
	}
	if copyJSON(r.Manifest, &j.Manifest) != nil {
		return domain.ProjectCopyJob{}, domain.ErrInvalidProjectCopy
	}
	if len(r.MediaReceipt) > 0 && copyJSON(r.MediaReceipt, &j.MediaReceipt) != nil {
		return domain.ProjectCopyJob{}, domain.ErrInvalidProjectCopy
	}
	if len(r.CanvasReceipt) > 0 && copyJSON(r.CanvasReceipt, &j.CanvasReceipt) != nil {
		return domain.ProjectCopyJob{}, domain.ErrInvalidProjectCopy
	}
	if len(r.ScriptReceipt) > 0 && copyJSON(r.ScriptReceipt, &j.ScriptReceipt) != nil {
		return domain.ProjectCopyJob{}, domain.ErrInvalidProjectCopy
	}
	if len(r.BibleReceipt) > 0 && copyJSON(r.BibleReceipt, &j.BibleReceipt) != nil {
		return domain.ProjectCopyJob{}, domain.ErrInvalidProjectCopy
	}
	return j, j.Validate()
}

func readCopyJob(tx *gorm.DB, actor identityapp.Principal, id uuid.UUID, write bool) (domain.ProjectCopyJob, error) {
	var row copyJobRow
	read := tx.Table("workspace.project_copy_job").
		Select(copyJobColumns).
		Where("id = ? AND org_id = ?", id, actor.OrgID).
		Scan(&row)
	if read.Error != nil {
		return domain.ProjectCopyJob{}, read.Error
	}
	if read.RowsAffected != 1 {
		return domain.ProjectCopyJob{}, workspacesource.ErrProjectNotFound
	}
	// Both request reads and writes retain the exact source/target rows before
	// taking the job lock. Writers acquire the strongest lock on their first read.
	lockStrength := "SHARE"
	if write {
		lockStrength = "UPDATE"
	}
	var projects []struct{ ID uuid.UUID }
	if err := tx.Table("workspace.project").
		Select("id").
		Where("org_id = ? AND id IN ?", actor.OrgID, []uuid.UUID{row.SourceProjectID, row.TargetProjectID}).
		Order("id").
		Clauses(clause.Locking{Strength: lockStrength}).
		Scan(&projects).Error; err != nil {
		return domain.ProjectCopyJob{}, err
	}
	if len(projects) != 2 {
		return domain.ProjectCopyJob{}, workspacesource.ErrProjectNotFound
	}
	read = tx.Table("workspace.project_copy_job").
		Select(copyJobColumns).
		Where("id = ? AND org_id = ?", id, actor.OrgID).
		Clauses(clause.Locking{Strength: lockStrength}).
		Scan(&row)
	if read.Error != nil {
		return domain.ProjectCopyJob{}, read.Error
	}
	if read.RowsAffected != 1 {
		return domain.ProjectCopyJob{}, workspacesource.ErrProjectNotFound
	}
	return row.job()
}

// Find reads a current job under the actor's live request session and scope.
func (s *ProjectCopyStore) Find(ctx context.Context, actor identityapp.Principal, id uuid.UUID) (domain.ProjectCopyJob, error) {
	return s.find(ctx, actor, id, false)
}

// FindForWorker reads a bound execution job under current durable worker authority.
func (s *ProjectCopyStore) FindForWorker(ctx context.Context, actor identityapp.Principal, id uuid.UUID) (domain.ProjectCopyJob, error) {
	return s.find(ctx, actor, id, true)
}

func (s *ProjectCopyStore) find(ctx context.Context, actor identityapp.Principal, id uuid.UUID, worker bool) (domain.ProjectCopyJob, error) {
	if s == nil || s.db == nil || id == uuid.Nil {
		return domain.ProjectCopyJob{}, workspacesource.ErrProjectDependencyUnavailable
	}
	var saved domain.ProjectCopyJob
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		var err error
		saved, err = s.authorizedCopy(ctx, tx, actor, id, false, worker)
		return err
	})
	return saved, err
}

func saveCopyJob(tx *gorm.DB, before, after domain.ProjectCopyJob) error {
	if after.Validate() != nil || after.Revision != before.Revision+1 {
		return domain.ErrInvalidProjectCopy
	}
	var media, canvas, script, bible *platformdb.JSONB
	if after.MediaReceipt != nil {
		body, err := json.Marshal(after.MediaReceipt)
		if err != nil {
			return err
		}
		v := platformdb.JSONB(body)
		media = &v
	}
	if after.CanvasReceipt != nil {
		body, err := json.Marshal(after.CanvasReceipt)
		if err != nil {
			return err
		}
		v := platformdb.JSONB(body)
		canvas = &v
	}
	if after.ScriptReceipt != nil {
		body, err := json.Marshal(after.ScriptReceipt)
		if err != nil {
			return err
		}
		v := platformdb.JSONB(body)
		script = &v
	}
	if after.BibleReceipt != nil {
		body, err := json.Marshal(after.BibleReceipt)
		if err != nil {
			return err
		}
		v := platformdb.JSONB(body)
		bible = &v
	}
	var worker *uuid.UUID
	if after.WorkerID != uuid.Nil {
		id := after.WorkerID
		worker = &id
	}
	update := tx.Table("workspace.project_copy_job").
		Where("id = ? AND org_id = ? AND revision = ? AND worker_id IS NOT DISTINCT FROM ?::uuid",
			after.ID, after.OrgID, before.Revision, nullableCopyWorker(before.WorkerID)).
		Updates(map[string]any{
			"execution_actor_id":       nullableCopyWorker(after.ExecutionActorID),
			"status":                   after.Status,
			"stage":                    after.Stage,
			"revision":                 after.Revision,
			"attempt":                  after.Attempt,
			"worker_id":                worker,
			"started_at":               after.StartedAt,
			"media_receipt":            media,
			"canvas_receipt":           canvas,
			"script_receipt":           script,
			"bible_receipt":            bible,
			"failure_code":             after.FailureCode,
			"retryable":                after.Retryable,
			"needs_reconciliation":     after.NeedsReconciliation,
			"cancellation_requested":   after.CancellationRequested,
			"reconciliation_requested": after.ReconciliationRequested,
			"execution_unconfirmed":    after.ExecutionUnconfirmed,
			"update_time":              gorm.Expr("statement_timestamp()"),
		})
	if update.Error != nil {
		return fmt.Errorf("persist project copy checkpoint: %w", update.Error)
	}
	if update.RowsAffected != 1 {
		return domain.ErrProjectCopyWorkerConflict
	}
	return nil
}

func nullableCopyWorker(id uuid.UUID) any {
	if id == uuid.Nil {
		return nil
	}
	return id
}

func copyChanged(tx *gorm.DB, job domain.ProjectCopyJob, action string, now time.Time) error {
	id := uuid.New()
	topic := "glowloom.workspace.project_copy_changed"
	if action == "requested" || action == "retry" || action == "cancel" || action == "reconcile" {
		topic = "glowloom.workspace.project_copy_requested"
	}
	payload, err := json.Marshal(map[string]any{"event_id": id, "event_type": topic, "occurred_at": now.UTC(), "org_id": job.OrgID, "project_id": job.SourceProjectID, "actor": map[string]any{"kind": "user", "id": job.ExecutionActor()}, "aggregate": map[string]any{"type": "project_copy", "id": job.ID, "revision": job.Revision}, "data": map[string]any{"copy_job_id": job.ID, "source_project_id": job.SourceProjectID, "target_project_id": job.TargetProjectID, "status": job.Status, "stage": job.Stage, "revision": job.Revision, "action": action}})
	if err != nil {
		return err
	}
	if topic == "glowloom.workspace.project_copy_requested" {
		if err := taskruntime.EnqueueReference(tx.Statement.Context, tx, task.Copy, id.String(), time.Now().UTC(), application.ProjectCopyWorkID{OrgID: job.OrgID, JobID: job.ID}); err != nil {
			return err
		}
	}
	if err := insertOutboxEvent(tx, id, topic, job.ID.String(), payload).Error; err != nil {
		return err
	}
	terminal := map[string]string{"published": "project.copy_completed", "failed": "project.copy_failed", "cancelled": "project.copy_cancelled"}[action]
	if terminal != "" {
		return copyAudit(tx, job, identityapp.Principal{ID: job.ActorID, OrgID: job.OrgID}, terminal, job.RequestID, now)
	}
	return nil
}

// Claim claims one waiting attempt or an explicit same-key reconciliation attempt.
func (s *ProjectCopyStore) Claim(ctx context.Context, actor identityapp.Principal, id, worker uuid.UUID, reconcile bool, now time.Time) (domain.ProjectCopyJob, error) {
	var saved domain.ProjectCopyJob
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		before, err := s.authorizedCopy(ctx, tx, actor, id, true, true)
		if err != nil {
			return err
		}
		if before.ExecutionActor() != actor.ID {
			return identityapp.ErrForbidden
		}
		saved = before
		if reconcile {
			err = saved.ResumeReconciliation(worker)
		} else {
			err = saved.Start(worker, now)
		}
		if err != nil {
			return err
		}
		if err := saveCopyJob(tx, before, saved); err != nil {
			return err
		}
		return copyChanged(tx, saved, "claimed", now)
	})
	return saved, err
}

// UseAttempt runs an owner checkpoint only under a live worker and exact stage fence.
// The callback must perform database work only; external bytes run after this transaction.
func (s *ProjectCopyStore) UseAttempt(ctx context.Context, actor identityapp.Principal, id, worker uuid.UUID, stage string, use func(application.ProjectCopyOwners, domain.ProjectCopyJob) error) error {
	if s == nil || s.db == nil || use == nil || worker == uuid.Nil {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	return taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		job, err := s.authorizedCopy(ctx, tx, actor, id, true, true)
		if err != nil {
			return err
		}
		if job.ExecutionActor() != actor.ID {
			return identityapp.ErrForbidden
		}
		if job.WorkerID != worker {
			return domain.ErrProjectCopyWorkerConflict
		}
		if job.Stage != stage || (stage == "cleanup" && job.Status != "cancel_requested") || (stage != "cleanup" && (job.Status != "running" || job.CancellationRequested)) {
			return domain.ErrProjectCopyStateConflict
		}
		owners, err := s.transactionOwners(tx)
		if err != nil {
			return err
		}
		return use(owners, job)
	})
}

// CompleteMedia registers all checked objects and advances the same job atomically.
func (s *ProjectCopyStore) CompleteMedia(ctx context.Context, actor identityapp.Principal, id, worker uuid.UUID) (domain.ProjectCopyJob, error) {
	return s.completeOwner(ctx, actor, id, worker, "media")
}

// CompleteCanvases writes every private graph and advances the same job atomically.
func (s *ProjectCopyStore) CompleteCanvases(ctx context.Context, actor identityapp.Principal, id, worker uuid.UUID) (domain.ProjectCopyJob, error) {
	return s.completeOwner(ctx, actor, id, worker, "canvases")
}

func (s *ProjectCopyStore) completeOwner(ctx context.Context, actor identityapp.Principal, id, worker uuid.UUID, stage string) (domain.ProjectCopyJob, error) {
	var saved domain.ProjectCopyJob
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		before, err := s.authorizedCopy(ctx, tx, actor, id, true, true)
		if err != nil {
			return err
		}
		if before.ExecutionActor() != actor.ID {
			return identityapp.ErrForbidden
		}
		if before.WorkerID != worker || worker == uuid.Nil {
			return domain.ErrProjectCopyWorkerConflict
		}
		if before.Stage != stage || before.Status != "running" || before.CancellationRequested {
			return domain.ErrProjectCopyStateConflict
		}
		owners, err := s.transactionOwners(tx)
		if err != nil {
			return err
		}
		saved = before
		if stage == "media" {
			receipt, err := owners.Media.Register(ctx, projectCopyMediaActor(actor), copyMediaBinding(before), copyMediaSnapshot(before))
			if err != nil {
				return err
			}
			if err := bindCopyProjectCover(ctx, tx, actor, before, owners.Cover); err != nil {
				return err
			}
			if err := saved.AcceptMediaReceipt(worker, domain.ProjectCopyReceipt{ManifestSHA256: receipt.ManifestSHA256, ContentSHA256: receipt.ContentSHA256, PrimaryCount: receipt.Assets, SecondaryCount: receipt.Renditions}); err != nil {
				return err
			}
		} else {
			receipt, err := owners.Canvas.Copy(ctx, actor, copyCanvasBinding(before), copyCanvasSnapshot(before))
			if err != nil {
				return err
			}
			if err := bindCopyPrimaryCanvas(ctx, tx, before, owners.Canvas); err != nil {
				return err
			}
			if err := saved.AcceptCanvasReceipt(worker, domain.ProjectCopyReceipt{ManifestSHA256: receipt.ManifestSHA256, ContentSHA256: receipt.ContentSHA256, PrimaryCount: receipt.Documents, SecondaryCount: receipt.ClearedOperationBindings}); err != nil {
				return err
			}
		}
		if err != nil {
			return err
		}
		if err := saveCopyJob(tx, before, saved); err != nil {
			return err
		}
		return copyChanged(tx, saved, "checkpoint", time.Now())
	})
	return saved, err
}

// Bind the primary document after its owner has materialized the frozen graph,
// in the same fenced transaction. Never choose an arbitrary target document.
func bindCopyPrimaryCanvas(ctx context.Context, tx *gorm.DB, job domain.ProjectCopyJob, owner application.ProjectCopyCanvasOwner) error {
	frozen, err := readFrozenCopyWorkspace(tx, job)
	if err != nil {
		return err
	}
	if frozen.Target.CanvasID == uuid.Nil {
		return nil
	}
	inspector, ok := owner.(interface {
		VerifyIndependentPrimary(context.Context, uuid.UUID, uuid.UUID) (bool, error)
	})
	if !ok {
		return ErrUnavailable
	}
	verified, err := inspector.VerifyIndependentPrimary(ctx, job.TargetProjectID, frozen.Target.CanvasID)
	if err != nil {
		return err
	}
	if !verified {
		return domain.ErrInvalidProjectCopy
	}
	written := tx.Table("workspace.project").
		Where("id = ? AND org_id = ? AND status = ? AND NOT is_delete AND initial_canvas_id IS NULL",
			job.TargetProjectID, job.OrgID, "copying").
		Update("initial_canvas_id", frozen.Target.CanvasID)
	if written.Error != nil {
		return written.Error
	}
	if written.RowsAffected != 1 {
		return domain.ErrInvalidProjectCopy
	}
	return nil
}

// Publish activates the entire target and completes the job in the same transaction.
func (s *ProjectCopyStore) Publish(ctx context.Context, actor identityapp.Principal, id, worker uuid.UUID) (domain.ProjectCopyJob, error) {
	var saved domain.ProjectCopyJob
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		before, err := s.authorizedCopy(ctx, tx, actor, id, true, true)
		if err != nil {
			return err
		}
		if before.ExecutionActor() != actor.ID {
			return identityapp.ErrForbidden
		}
		saved = before
		if err := saved.Publish(worker); err != nil {
			return err
		}
		if err := verifyCopyWorkspace(tx, before); err != nil {
			return err
		}
		owners, err := s.transactionOwners(tx)
		if err != nil {
			return err
		}
		media, err := owners.Media.Register(ctx, projectCopyMediaActor(actor), copyMediaBinding(before), copyMediaSnapshot(before))
		if err != nil {
			return err
		}
		if err := verifyCopyProjectCover(ctx, tx, actor, before, owners.Cover); err != nil {
			return err
		}
		canvas, err := owners.Canvas.Copy(ctx, actor, copyCanvasBinding(before), copyCanvasSnapshot(before))
		if err != nil {
			return err
		}
		if before.MediaReceipt == nil || before.CanvasReceipt == nil || media.ContentSHA256 != before.MediaReceipt.ContentSHA256 || canvas.ContentSHA256 != before.CanvasReceipt.ContentSHA256 {
			return domain.ErrInvalidProjectCopy
		}
		if err := s.verifyScript(ctx, tx, actor, before, worker); err != nil {
			return err
		}
		if err := s.verifyBible(ctx, tx, actor, before, worker); err != nil {
			return err
		}
		if err := owners.Budget.VerifyCopyTargetBudget(ctx, actor, before.TargetProjectID); err != nil {
			return err
		}
		update := tx.Table("workspace.project").
			Where("id = ? AND org_id = ? AND status = ? AND NOT is_delete AND revision = 1",
				saved.TargetProjectID, saved.OrgID, "copying").
			Updates(map[string]any{
				"status":   "active",
				"revision": gorm.Expr("revision + 1"),
			})
		if update.Error != nil {
			return update.Error
		}
		if update.RowsAffected != 1 {
			return domain.ErrProjectCopyStateConflict
		}
		if err := saveCopyJob(tx, before, saved); err != nil {
			return err
		}
		return copyChanged(tx, saved, "published", time.Now())
	})
	return saved, err
}

// Fail preserves uncertainty and cancellation after a stopped owned attempt.
func (s *ProjectCopyStore) Fail(ctx context.Context, actor identityapp.Principal, id, worker uuid.UUID, code string, retryable, unknown bool) (domain.ProjectCopyJob, error) {
	var saved domain.ProjectCopyJob
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		before, err := s.authorizedCopy(ctx, tx, actor, id, true, true)
		if err != nil {
			return err
		}
		if before.ExecutionActor() != actor.ID {
			return identityapp.ErrForbidden
		}
		saved = before
		if err := saved.Fail(worker, code, retryable, unknown); err != nil {
			return err
		}
		if err := saveCopyJob(tx, before, saved); err != nil {
			return err
		}
		return copyChanged(tx, saved, "failed", time.Now())
	})
	return saved, err
}

// FinishCancelled commits only after byte absence and both owners' cleanup receipts.
func (s *ProjectCopyStore) FinishCancelled(ctx context.Context, actor identityapp.Principal, id, worker uuid.UUID) (domain.ProjectCopyJob, error) {
	var saved domain.ProjectCopyJob
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		before, err := s.authorizedCopy(ctx, tx, actor, id, true, true)
		if err != nil {
			return err
		}
		if before.ExecutionActor() != actor.ID {
			return identityapp.ErrForbidden
		}
		if before.Status == "cancelled" && worker != uuid.Nil {
			saved = before
			return nil
		}
		if before.Status != "cancel_requested" || before.WorkerID != worker || worker == uuid.Nil {
			return domain.ErrProjectCopyWorkerConflict
		}
		owners, err := s.transactionOwners(tx)
		if err != nil {
			return err
		}
		if err := owners.Media.FinishCleanup(ctx, projectCopyMediaActor(actor), copyMediaBinding(before), copyMediaSnapshot(before)); err != nil {
			return err
		}
		if err := owners.Canvas.Cleanup(ctx, actor, copyCanvasBinding(before), copyCanvasSnapshot(before)); err != nil {
			return err
		}
		if err := s.finishScriptCleanup(ctx, tx, actor, before, worker); err != nil {
			return err
		}
		if err := s.finishBibleCleanup(ctx, tx, actor, before, worker); err != nil {
			return err
		}
		saved = before
		if err := saved.ConfirmCancelled(worker, true); err != nil {
			return err
		}
		if err := retireCopyTarget(tx, before, time.Now().UTC()); err != nil {
			return err
		}
		if err := saveCopyJob(tx, before, saved); err != nil {
			return err
		}
		return copyChanged(tx, saved, "cancelled", time.Now())
	})
	return saved, err
}
