package aigateway

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// Control preserves one authorized business command and its durable public receipt.
// Recovery only reopens original archival work; it never creates another execution.
func (c Creation) Control(ctx context.Context, a identity.Principal, p, id uuid.UUID, target, action, key string) (operation.WorkflowControlResult, error) {
	var out operation.WorkflowControlResult
	k, err := uuid.Parse(key)
	if err != nil || k == uuid.Nil || (target != "operation" && target != "batch") || (action != "cancel" && action != "recover" && action != "resume") {
		return out, domain.ErrInvalid
	}
	command := uuid.NewSHA1(k, []byte("ai/control"))
	hash := domain.Digest(canonical(struct {
		Scope, Project, Target uuid.UUID
		Type, Action           string
	}{a.ScopeID, p, id, target, action}))
	err = c.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := c.auth()(ctx, tx, a, a.ScopeID, p, false); err != nil {
			return err
		}
		if err := pggateway.LockProjectCommand(ctx, tx, a.ID, command); err != nil {
			return err
		}
		prior, found, err := pggateway.ReadProjectCommand(ctx, tx, a.ID, command)
		if err != nil {
			return err
		}
		if found {
			if prior.InputHash != hash {
				return domain.ErrConflict
			}
			return json.Unmarshal(prior.Response, &out)
		}
		runtime := *c.Runtime
		runtime.DB = tx
		inner := c
		inner.Runtime = &runtime
		ids := []uuid.UUID{id}
		if target == "batch" {
			if err := pggateway.LockBatchDecision(tx, id); err != nil {
				return err
			}
			var err error
			ids, err = c.batchIDs(ctx, tx, a, p, id)
			if err != nil {
				return err
			}
		}
		out = operation.WorkflowControlResult{RequestID: k, EventID: uuid.New(), TargetID: id, TargetType: target, Action: action}
		for _, oid := range ids {
			if err := pggateway.LockCreation(ctx, tx, oid); err != nil {
				return err
			}
			row, err := pggateway.ReadCreation(ctx, tx, a.ScopeID, p, oid)
			if err != nil {
				return err
			}
			if row.ActorID != a.ID {
				return domain.ErrForbidden
			}
			if row.State == "closed" {
				continue
			}
			if row.State == "quoted" {
				if target != "batch" || action != "cancel" {
					return domain.ErrConflict
				}
				if err := pggateway.CloseQuotedCreation(ctx, tx, oid); err != nil {
					return err
				}
				out.Accepted = true
				continue
			}
			store := inner.store(tx, a)
			record, err := store.Read(ctx, a.ScopeID, oid)
			if err != nil {
				return err
			}
			if action == "cancel" {
				if record.State == "settled" || record.State == "released" {
					continue
				}
				call, err := store.LoadQuote(ctx, a.ScopeID, oid)
				if err != nil {
					return err
				}
				if _, err = store.CancelQueued(ctx, call); err != nil {
					return err
				}
				out.Accepted = true
				continue
			}
			if action == "resume" {
				continue
			} // Terminal original requests never regenerate.
			if record.State == "received" {
				if _, err = store.Settle(ctx, oid); err != nil {
					return err
				}
				out.Accepted = true
			}
			// The original persisted kind and business ID are the only recovery target.
			// An active lease, successful completion, or pending review is not reopened.
			reopened, err := taskruntime.ReopenFailed(ctx, tx, pggateway.DeliveryKind, oid.String(), time.Now(),
				pggateway.RecoverableDeliverySource(ctx, tx, oid))
			if err != nil {
				return err
			}
			out.Accepted = out.Accepted || reopened
		}
		return pggateway.SaveProjectCommand(ctx, tx, a.ID, command, hash, canonical(out))
	})
	return out, err
}
