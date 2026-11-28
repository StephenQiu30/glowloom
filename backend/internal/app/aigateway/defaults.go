package aigateway

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	workspacedomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// Defaults keeps the owning project map and resolves every choice against the available model directory.
type Defaults struct{ Runtime *Runtime }

type modelDefaultsReceipt struct {
	Defaults workspace.ModelDefaults `json:"model_defaults"`
}

type modelDefaultsFingerprint struct {
	ScopeID          uuid.UUID
	ProjectID        uuid.UUID
	ExpectedRevision int64
	DefaultModels    map[string]string
}

type legacyModelDefaultsFingerprint struct {
	Contract string
	OrgID    uuid.UUID
	Project  uuid.UUID
	Revision int64
	Models   map[string]string
}

// ReadModelDefaults reads the default model map under the workspace read lock.
func (d Defaults) ReadModelDefaults(ctx context.Context, a identity.Principal, id uuid.UUID) (workspace.ModelDefaults, error) {
	var out workspace.ModelDefaults
	err := d.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		project, err := scopewire.ProvideProjectContentAccess(tx).Authorize(ctx, a, id, false)
		if err != nil {
			return err
		}
		var raw []byte
		if err := tx.Raw("SELECT default_models FROM workspace.project WHERE id=?", id).Row().Scan(&raw); err != nil {
			return fmt.Errorf("read project default models: %w", err)
		}
		out.ProjectID, out.Revision = id, project.Revision
		return json.Unmarshal(raw, &out.DefaultModels)
	})
	return out, err
}

// SaveModelDefaults commits the defaults, reusable receipt and audit action together.
func (d Defaults) SaveModelDefaults(ctx context.Context, a identity.Principal, in workspace.ModelDefaultsChange, audit identity.OutboxEvent) (workspace.ModelDefaults, error) {
	var out workspace.ModelDefaults
	if audit.ID == uuid.Nil || audit.Topic != "glowloom.audit.recorded.v1" || audit.PartitionKey != in.ProjectID.String() || len(audit.Payload) == 0 {
		return out, workspace.ErrInvalidModelDefaults
	}
	hash := domain.Digest(canonical(modelDefaultsFingerprint{
		ScopeID: a.ScopeID, ProjectID: in.ProjectID, ExpectedRevision: in.ExpectedRevision, DefaultModels: in.DefaultModels,
	}))
	err := d.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		project, err := scopewire.ProvideProjectContentAccess(tx).Authorize(ctx, a, in.ProjectID, true)
		if err != nil {
			return err
		}
		replayed, err := replayModelDefaults(tx, a, in, hash, &out)
		if err != nil || replayed {
			return err
		}
		if project.Revision != in.ExpectedRevision {
			return workspacedomain.ErrProjectRevisionConflict
		}
		for capability, name := range in.DefaultModels {
			var matches int64
			if err := tx.Raw("SELECT count(*) FROM ai.available_model WHERE name=? AND capability=?", name, capability).Row().Scan(&matches); err != nil {
				return fmt.Errorf("check default model availability: %w", err)
			}
			if matches != 1 {
				return workspace.ErrDefaultModelUnavailable
			}
		}
		q := tx.Exec("UPDATE workspace.project SET default_models=?::jsonb,revision=revision+1,update_time=clock_timestamp() WHERE id=? AND revision=? AND status='active'", string(canonical(in.DefaultModels)), in.ProjectID, in.ExpectedRevision)
		if q.Error != nil {
			return fmt.Errorf("update project default models: %w", q.Error)
		}
		if q.RowsAffected != 1 {
			return workspacedomain.ErrProjectRevisionConflict
		}
		out = workspace.ModelDefaults{ProjectID: in.ProjectID, Revision: in.ExpectedRevision + 1, DefaultModels: in.DefaultModels}
		q = tx.Exec("INSERT INTO ai.project_command(actor_id,command_key,input_hash,response) VALUES(?,?,?,?::jsonb) ON CONFLICT (actor_id,command_key) DO NOTHING",
			a.ID, in.IdempotencyKey, hash, string(canonical(modelDefaultsReceipt{Defaults: out})))
		if q.Error != nil {
			return fmt.Errorf("record default models receipt: %w", q.Error)
		}
		if q.RowsAffected != 1 {
			return workspacesource.ErrIdempotencyConflict
		}
		if err := tx.Exec("INSERT INTO infra.outbox(id,topic,partition_key,payload) VALUES(?,?,?,?::jsonb)", audit.ID, audit.Topic, audit.PartitionKey, string(audit.Payload)).Error; err != nil {
			return fmt.Errorf("record default models audit: %w", err)
		}
		return nil
	})
	return out, err
}

// replayModelDefaults accepts receipts from both earlier storage contracts.
func replayModelDefaults(tx *gorm.DB, actor identity.Principal, in workspace.ModelDefaultsChange, hash string, out *workspace.ModelDefaults) (bool, error) {
	var stored struct {
		InputHash string
		Response  []byte
	}
	q := tx.Raw("SELECT input_hash,response FROM ai.project_command WHERE actor_id=? AND command_key=?", actor.ID, in.IdempotencyKey).Scan(&stored)
	if q.Error != nil {
		return false, fmt.Errorf("read default models receipt: %w", q.Error)
	}
	if q.RowsAffected == 1 {
		var receipt modelDefaultsReceipt
		if err := json.Unmarshal(stored.Response, &receipt); err != nil {
			return false, fmt.Errorf("decode default models receipt: %w", err)
		}
		if receipt.Defaults.ProjectID != uuid.Nil {
			if stored.InputHash != hash {
				return false, workspacesource.ErrIdempotencyConflict
			}
			*out = receipt.Defaults
			return true, nil
		}
		// The flat gateway response retained all business inputs but omitted its transport request ID.
		var previous workspace.ModelDefaults
		if err := json.Unmarshal(stored.Response, &previous); err != nil {
			return false, fmt.Errorf("decode earlier gateway default models receipt: %w", err)
		}
		if previous.ProjectID != in.ProjectID || previous.Revision != in.ExpectedRevision+1 ||
			previous.DefaultModels == nil || !maps.Equal(previous.DefaultModels, in.DefaultModels) {
			return false, workspacesource.ErrIdempotencyConflict
		}
		*out = previous
		return true, nil
	}
	var legacy struct {
		RequestHash string
		StatusCode  int
		Response    []byte
	}
	q = tx.Raw(`SELECT request_hash,status_code,response_body AS response FROM infra.idempotency_record
		WHERE service_owner=infra.runtime_owner() AND actor_id=? AND idem_key=? AND NOT is_delete AND expires_at>statement_timestamp()
		  AND jsonb_typeof(response_body->'default_models')='object' AND jsonb_exists(response_body,'project_id')`,
		actor.ID, in.IdempotencyKey.String()).Scan(&legacy)
	if q.Error != nil {
		return false, fmt.Errorf("read legacy default models receipt: %w", q.Error)
	}
	if q.RowsAffected == 0 {
		return false, nil
	}
	legacyBody, err := json.Marshal(legacyModelDefaultsFingerprint{
		Contract: "project.model-defaults.v1", OrgID: actor.OrgID, Project: in.ProjectID,
		Revision: in.ExpectedRevision, Models: in.DefaultModels,
	})
	if err != nil {
		return false, fmt.Errorf("encode legacy default models receipt: %w", err)
	}
	if legacy.RequestHash != domain.Digest(legacyBody) || legacy.StatusCode != 200 {
		return false, workspacesource.ErrIdempotencyConflict
	}
	return true, json.Unmarshal(legacy.Response, out)
}

// FindBudget projects the new optional project cap; an uncapped project is bounded by its actual wallet.
func (d Defaults) FindBudget(ctx context.Context, a identity.Principal, p uuid.UUID) (billingdomain.Budget, error) {
	out := billingdomain.Budget{ID: p, ProjectID: p, Revision: 1}
	err := d.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := Authority(ctx, tx, a, a.ScopeID, p, false); err != nil {
			return err
		}
		var row struct{ LimitCredits, Held, Spent int64 }
		q := tx.Raw("SELECT limit_credits,held,spent FROM ai.budget WHERE scope_id=? AND id=?", a.ScopeID, p).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			var available int64
			if err := tx.Raw("SELECT COALESCE((SELECT available FROM ai.account WHERE scope_id=?),0)", a.ScopeID).Row().Scan(&available); err != nil {
				return err
			}
			row.LimitCredits = available
		}
		if row.LimitCredits > 92233720368547 || row.Held > 92233720368547 || row.Spent > 92233720368547 {
			return domain.ErrInvalid
		}
		out.LimitMicros = row.LimitCredits * 100000
		out.ReservedMicros = row.Held * 100000
		out.SettledMicros = row.Spent * 100000
		return out.Validate()
	})
	return out, err
}
