package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type projectCanvasExecution struct {
	Seed   *canvas.AssetSeed `json:"seed,omitempty"`
	Actor  identity.Principal
	Events []identity.OutboxEvent
}

type projectCanvasSourceRow struct {
	OperationID, ProjectID uuid.UUID
	State, RequestHash     string
	Body, Execution        platformdb.JSONB
}

func (r projectCanvasSourceRow) decode() (application.ProjectProvisioning, []identity.OutboxEvent, error) {
	var project domain.Project
	var work projectCanvasExecution
	if json.Unmarshal(r.Body, &project) != nil || json.Unmarshal(r.Execution, &work) != nil ||
		r.OperationID == uuid.Nil || project.ID != r.ProjectID || project.CanvasID == uuid.Nil || project.OwnerID != work.Actor.ID ||
		project.OrgID != work.Actor.OrgID || !validProjectCreatedEvents(work.Actor, project, work.Events) {
		return application.ProjectProvisioning{}, nil, workspacesource.ErrProjectDependencyUnavailable
	}
	return application.ProjectProvisioning{Seed: work.Seed, Actor: work.Actor, OperationID: r.OperationID, Project: project, State: r.State}, work.Events, nil
}

const provisionSourceColumns = `canvas_operation_id AS operation_id,project_id,canvas_provision_state AS state,request_hash,response_body AS body,canvas_execution AS execution`

func (s *Store) reserveCanvasProject(ctx context.Context, actor identity.Principal, project domain.Project, events []identity.OutboxEvent, request workspacesource.ProjectCreationRequest) (domain.Project, error) {
	var result domain.Project
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireScope(ctx, tx, actor, true); err != nil {
			return err
		}
		if err := lockProjectCreation(tx, actor.ID, request.Key); err != nil {
			return err
		}
		var row projectCanvasSourceRow
		read := tx.Table("workspace.project_creation_receipt").
			Select(provisionSourceColumns).
			Where("actor_id = ? AND idem_key = ?", actor.ID, request.Key).
			Scan(&row)
		if read.Error != nil {
			return read.Error
		}
		if read.RowsAffected == 1 {
			if row.RequestHash != request.Hash {
				return workspacesource.ErrIdempotencyConflict
			}
			if row.OperationID == uuid.Nil {
				_, err := replayProjectCreation(tx, actor, request, &result)
				return err
			}
			record, _, err := row.decode()
			if err != nil {
				return err
			}
			if (record.Seed == nil) != (s.assetSeed == nil) || (record.Seed != nil && *record.Seed != *s.assetSeed) {
				return workspacesource.ErrIdempotencyConflict
			}
			result = record.Project
			switch record.State {
			case "created":
				var count int64
				if err := tx.Table("workspace.project").
					Where("id = ? AND org_id = ? AND owner_scope_id = ? AND NOT is_delete",
						result.ID, actor.OrgID, actor.ScopeID).
					Limit(1).Count(&count).Error; err != nil {
					return err
				}
				if count == 0 {
					return ErrProjectNotFound
				}
			case "pending", "aborting":
				result.Status = "provisioning"
			case "failed":
				return workspacesource.ErrProjectProvisioningFailed
			default:
				return workspacesource.ErrProjectDependencyUnavailable
			}
			return nil
		}
		if err := requireUsablePreset(tx, project, actor.ScopeID); err != nil {
			return err
		}
		reserved := project
		reserved.CanvasID, reserved.Status = uuid.Nil, "provisioning"
		if err := insertProjectRow(tx, reserved, actor.ScopeID); err != nil {
			return err
		}
		var times struct {
			CreateTime time.Time
			UpdateTime time.Time
		}
		if err := tx.Table("workspace.project").Select("create_time, update_time").Where("id = ?", project.ID).Take(&times).Error; err != nil {
			return err
		}
		project.CreateTime, project.UpdateTime = times.CreateTime, times.UpdateTime
		body, err := json.Marshal(project)
		if err != nil {
			return err
		}
		work, err := json.Marshal(projectCanvasExecution{Seed: s.assetSeed, Actor: actor, Events: events})
		if err != nil {
			return err
		}
		operation := uuid.NewSHA1(project.ID, []byte("initial-canvas/"+project.CanvasID.String()))
		pendingState := "pending"
		workJSON := platformdb.JSONB(work)
		if err := tx.Create(&projectCreationReceiptRecord{
			ActorID:              actor.ID,
			IdemKey:              request.Key,
			RequestHash:          request.Hash,
			ProjectID:            project.ID,
			ResponseBody:         platformdb.JSONB(body),
			CanvasOperationID:    &operation,
			CanvasProvisionState: &pendingState,
			CanvasExecution:      &workJSON,
		}).Error; err != nil {
			return err
		}
		event, err := json.Marshal(map[string]any{
			"event_id": operation, "event_type": application.ProjectCanvasProvisionTopic, "occurred_at": time.Now().UTC(),
			"org_id": actor.OrgID, "project_id": project.ID,
			"actor":     map[string]any{"kind": "user", "id": actor.ID},
			"aggregate": map[string]any{"type": "project", "id": project.ID},
			"data":      map[string]any{"operation_id": operation},
		})
		if err != nil {
			return err
		}
		if err := insertProjectEvents(tx, []identity.OutboxEvent{{ID: operation, Topic: application.ProjectCanvasProvisionTopic, PartitionKey: project.ID.String(), Payload: event}}); err != nil {
			return err
		}
		result = project
		result.Status = "provisioning"
		return nil
	})
	return result, err
}

// ReadProjectProvisioning recovers the saved project creation intent and Canvas receipt identity.
func (s *Store) ReadProjectProvisioning(ctx context.Context, operation uuid.UUID) (application.ProjectProvisioning, error) {
	row, err := readProvisioningRow(s.db.WithContext(ctx), operation, false)
	if err != nil {
		return application.ProjectProvisioning{}, err
	}
	record, _, err := row.decode()
	return record, err
}

func readProvisioningRow(tx *gorm.DB, operation uuid.UUID, lock bool) (projectCanvasSourceRow, error) {
	var row projectCanvasSourceRow
	q := tx.Table("workspace.project_creation_receipt").
		Select(provisionSourceColumns).
		Where("canvas_operation_id = ?", operation)
	if lock {
		q = q.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	read := q.Scan(&row)
	if read.Error != nil {
		return row, read.Error
	}
	if read.RowsAffected != 1 {
		return row, workspacesource.ErrProjectNotFound
	}
	return row, nil
}

// PublishProjectProvisioning makes a provisioned project visible with its budget and events.
func (s *Store) PublishProjectProvisioning(ctx context.Context, intent application.ProjectProvisioning) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireScope(ctx, tx, intent.Actor, true); err != nil {
			return err
		}
		row, err := readProvisioningRow(tx, intent.OperationID, true)
		if err != nil {
			return err
		}
		record, events, err := row.decode()
		if err != nil {
			return err
		}
		if record.Actor != intent.Actor || record.Project.ID != intent.Project.ID || record.Project.CanvasID != intent.Project.CanvasID {
			return workspacesource.ErrProjectDependencyUnavailable
		}
		if record.State == "created" {
			return nil
		}
		if record.State != "pending" {
			return workspacesource.ErrProjectProvisioningFailed
		}
		project := record.Project
		if err := requireUsablePreset(tx, project, record.Actor.ScopeID); err != nil {
			return err
		}
		updated := tx.Table("workspace.project").
			Where("id = ? AND org_id = ? AND owner_scope_id = ? AND status = ? AND initial_canvas_id IS NULL AND NOT is_delete",
				project.ID, project.OrgID, record.Actor.ScopeID, "provisioning").
			Updates(map[string]any{
				"initial_canvas_id": project.CanvasID,
				"status":            "active",
			})
		if updated.Error != nil {
			return updated.Error
		}
		if updated.RowsAffected != 1 {
			return workspacesource.ErrProjectDependencyUnavailable
		}
		if err := initializeProjectActivityAndBudget(tx, project.ID, record.Actor.ScopeID); err != nil {
			return err
		}
		if err := insertProjectEvents(tx, events); err != nil {
			return err
		}
		current, err := readProjectInTx(tx, project.OrgID, project.ID)
		if err != nil {
			return err
		}
		response, err := json.Marshal(current)
		if err != nil {
			return err
		}
		return tx.Table("workspace.project_creation_receipt").
			Where("canvas_operation_id = ?", intent.OperationID).
			Updates(map[string]any{
				"canvas_provision_state": "created",
				"response_body":          platformdb.JSONB(response),
			}).Error
	})
}

// BeginProjectProvisioningAbort reserves cancellation of a pending project creation.
func (s *Store) BeginProjectProvisioningAbort(ctx context.Context, operation uuid.UUID) (bool, error) {
	var started bool
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := readProvisioningRow(tx, operation, true)
		if err != nil {
			return err
		}
		switch row.State {
		case "created", "failed":
			return nil
		case "pending":
			if err := tx.Table("workspace.project_creation_receipt").
				Where("canvas_operation_id = ?", operation).
				Update("canvas_provision_state", "aborting").Error; err != nil {
				return err
			}
		case "aborting":
		default:
			return fmt.Errorf("invalid Canvas provisioning state")
		}
		started = true
		return nil
	})
	return started, err
}

// FinishProjectProvisioningAbort records failure after Canvas compensation completes.
func (s *Store) FinishProjectProvisioningAbort(ctx context.Context, operation uuid.UUID) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := readProvisioningRow(tx, operation, true)
		if err != nil {
			return err
		}
		if row.State == "failed" {
			return nil
		}
		if row.State != "aborting" {
			return workspacesource.ErrProjectDependencyUnavailable
		}
		return tx.Table("workspace.project_creation_receipt").
			Where("canvas_operation_id = ?", operation).
			Update("canvas_provision_state", "failed").Error
	})
}
