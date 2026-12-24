package aigateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	workspacedomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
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

// ReadModelDefaults reads the default model map under the workspace read lock.
func (d Defaults) ReadModelDefaults(ctx context.Context, a identity.Principal, id uuid.UUID) (workspace.ModelDefaults, error) {
	var out workspace.ModelDefaults
	err := d.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		project, err := scopewire.ProvideProjectContentAccess(tx).Authorize(ctx, a, id, false)
		if err != nil {
			return err
		}
		out, err = pgworkspace.NewStore(tx).ReadProjectModelDefaults(ctx, id, project.OwnerScopeID)
		return err
	})
	return out, err
}

// SaveModelDefaults commits the defaults, reusable receipt and audit action together.
func (d Defaults) SaveModelDefaults(ctx context.Context, a identity.Principal, in workspace.ModelDefaultsChange, audit identity.OutboxEvent) (workspace.ModelDefaults, error) {
	var out workspace.ModelDefaults
	if audit.ID == uuid.Nil || audit.Topic != "glowloom.audit.recorded" || audit.PartitionKey != in.ProjectID.String() || len(audit.Payload) == 0 {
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
			_, err := readAvailableModel(tx, name, capability)
			if errors.Is(err, domain.ErrUnavailable) || errors.Is(err, domain.ErrInvalid) {
				return workspace.ErrDefaultModelUnavailable
			}
			if err != nil {
				return fmt.Errorf("check default model availability: %w", err)
			}
		}
		out, err = pgworkspace.NewStore(tx).ReplaceProjectModelDefaults(ctx, project.OwnerScopeID, workspace.ModelDefaults{
			ProjectID: in.ProjectID, Revision: in.ExpectedRevision, DefaultModels: in.DefaultModels,
		})
		if err != nil {
			return err
		}
		q := tx.Table("ai.project_command").
			Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "actor_id"}, {Name: "command_key"}},
				DoNothing: true,
			}).
			Create(&projectCommandRow{
				ActorID:    a.ID,
				CommandKey: in.IdempotencyKey,
				InputHash:  hash,
				Response:   platformdb.JSONB(canonical(modelDefaultsReceipt{Defaults: out})),
			})
		if q.Error != nil {
			return fmt.Errorf("record default models receipt: %w", q.Error)
		}
		if q.RowsAffected != 1 {
			return workspacesource.ErrIdempotencyConflict
		}
		if err := tx.Table("infra.outbox").Create(&outboxEventRow{
			ID:           audit.ID,
			Topic:        audit.Topic,
			PartitionKey: audit.PartitionKey,
			Payload:      platformdb.JSONB(audit.Payload),
		}).Error; err != nil {
			return fmt.Errorf("record default models audit: %w", err)
		}
		return nil
	})
	return out, err
}

// replayModelDefaults returns a prior receipt stored in ai.project_command.
func replayModelDefaults(tx *gorm.DB, actor identity.Principal, in workspace.ModelDefaultsChange, hash string, out *workspace.ModelDefaults) (bool, error) {
	var stored struct {
		InputHash string
		Response  []byte
	}
	q := tx.Table("ai.project_command").
		Select("input_hash, response").
		Where("actor_id = ? AND command_key = ?", actor.ID, in.IdempotencyKey).
		Scan(&stored)
	if q.Error != nil {
		return false, fmt.Errorf("read default models receipt: %w", q.Error)
	}
	if q.RowsAffected == 0 {
		return false, nil
	}
	var receipt modelDefaultsReceipt
	if err := json.Unmarshal(stored.Response, &receipt); err != nil {
		return false, fmt.Errorf("decode default models receipt: %w", err)
	}
	if receipt.Defaults.ProjectID == uuid.Nil || stored.InputHash != hash {
		return false, workspacesource.ErrIdempotencyConflict
	}
	*out = receipt.Defaults
	return true, nil
}

// FindBudget projects the new optional project cap; an uncapped project is bounded by its actual wallet.
func (d Defaults) FindBudget(ctx context.Context, a identity.Principal, p uuid.UUID) (billingdomain.Budget, error) {
	out := billingdomain.Budget{ID: p, ProjectID: p, Revision: 1}
	err := d.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := ReadAuthority(ctx, tx, a, a.ScopeID, p, false); err != nil {
			return err
		}
		var row struct{ LimitCredits, Held, Spent int64 }
		q := tx.Table("ai.budget").
			Select("limit_credits, held, spent").
			Where("scope_id = ? AND id = ?", a.ScopeID, p).
			Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		canRead, err := pg.CanReadLedger(tx, a.ScopeID, a.ID)
		if err != nil {
			return err
		}
		if q.RowsAffected == 0 || !canRead {
			available, err := pg.AvailableCredits(ctx, tx, a.ScopeID, a.ID, p, uuid.Nil)
			if err != nil {
				return err
			}
			row.LimitCredits, row.Held, row.Spent = available, 0, 0
		}
		if row.LimitCredits > billingdomain.MaxWholeCredits || row.Held > billingdomain.MaxWholeCredits || row.Spent > billingdomain.MaxWholeCredits {
			return domain.ErrInvalid
		}
		out.LimitMicros = row.LimitCredits * billingdomain.MicrosPerCredit
		out.ReservedMicros = row.Held * billingdomain.MicrosPerCredit
		out.SettledMicros = row.Spent * billingdomain.MicrosPerCredit
		return out.Validate()
	})
	return out, err
}

type projectCommandRow struct {
	ActorID    uuid.UUID        `gorm:"column:actor_id"`
	CommandKey uuid.UUID        `gorm:"column:command_key"`
	InputHash  string           `gorm:"column:input_hash"`
	Response   platformdb.JSONB `gorm:"column:response"`
}

type outboxEventRow struct {
	ID           uuid.UUID        `gorm:"column:id"`
	Topic        string           `gorm:"column:topic"`
	PartitionKey string           `gorm:"column:partition_key"`
	Payload      platformdb.JSONB `gorm:"column:payload"`
}
