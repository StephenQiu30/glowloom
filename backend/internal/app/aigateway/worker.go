package aigateway

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// RegisterWorker reuses Go Execution leases for dispatch and evidence-only settlement.
func (r *Runtime) RegisterWorker(handlers map[string]taskruntime.Handler) {
	handlers[pg.OnboardingKind] = r.onboard
	handlers[pg.ImageUsageKind] = r.recoverImageUsage
	handlers["ai.recover"] = r.recoverDispatch
	handlers[pg.DeliveryKind] = func(ctx context.Context, job taskruntime.Job) (time.Time, error) {
		id, err := uuid.Parse(job.BusinessID)
		if err != nil {
			return time.Time{}, err
		}
		if err = r.Deliver(ctx, id); err != nil {
			return time.Now().Add(5 * time.Second), err
		}
		return time.Time{}, nil
	}
	handlers["ai.poll"] = func(ctx context.Context, job taskruntime.Job) (time.Time, error) {
		id, err := uuid.Parse(job.BusinessID)
		if err != nil {
			return time.Time{}, err
		}
		// Status reads are evidence recovery, independent of a user's later session revocation.
		store := pg.New(r.DB, identity.Principal{ID: uuid.NameSpaceOID}, func(context.Context, *gorm.DB, identity.Principal, uuid.UUID, uuid.UUID, bool) error { return nil }).WithHeatmapInvalidator(r.HeatmapCache)
		d, err := store.PendingDispatch(ctx, id)
		if err != nil {
			return time.Now().Add(5 * time.Second), err
		}
		if !d.Send {
			if d.Record.State == "received" {
				_, err = store.Settle(ctx, id)
			}
			return time.Time{}, err
		}
		if r.Provider == nil {
			return time.Now().Add(5 * time.Second), domain.ErrUnavailable
		}
		receipt, err := r.Provider.Send(ctx, d, nil)
		if err != nil {
			_ = store.Unknown(ctx, id, d.Attempt)
			return time.Now().Add(30 * time.Second), nil
		}
		if receipt.Pending {
			return time.Now().Add(5 * time.Second), nil
		}
		if err = store.SaveReceipt(ctx, id, d.Attempt, receipt); err != nil {
			return time.Now().Add(5 * time.Second), err
		}
		_, err = store.Settle(ctx, id)
		if errors.Is(err, domain.ErrUnknown) {
			return time.Now().Add(5 * time.Second), nil
		}
		return time.Time{}, err
	}
	handlers[pg.ExecutionKind] = (Creation{Runtime: r}).Execute
	handlers[pg.SettlementKind] = func(ctx context.Context, job taskruntime.Job) (time.Time, error) {
		id, err := uuid.Parse(job.BusinessID)
		if err != nil {
			return time.Time{}, err
		}
		record, err := pg.New(r.DB, identity.Principal{}, nil).WithHeatmapInvalidator(r.HeatmapCache).Settle(ctx, id)
		if errors.Is(err, domain.ErrFunds) || errors.Is(err, domain.ErrBudget) {
			return time.Now().Add(time.Minute), nil
		}
		if err != nil {
			return time.Now().Add(time.Second), err
		}
		// Atomic with the receipt or a proven pre-send release. Replaying
		// this job only acknowledges a durable decision; it cannot send.
		if record.ReleaseID == uuid.Nil || record.Origin == "agent_gateway" {
			return time.Time{}, nil
		}
		ack := &contract.AcknowledgeSettlementRequest{RequestID: id.String(), ScopeID: record.Scope.String(), ModelReleaseID: record.ReleaseID.String()}
		switch {
		case record.State == "released" && record.Receipt == nil:
			ack.ReleasedBeforeSend = true
		case (record.State == "settled" || record.State == "released") && record.Receipt != nil && record.Receipt.AgentDispatchID != "":
			if record.Receipt.DeliveryFailed {
				ack.ProviderFailed = &record.Receipt.DeliveryFailed
			}
			ack.DispatchID = record.Receipt.AgentDispatchID
			ack.AttemptID = record.Receipt.AgentAttemptID
			ack.ProviderRequestID = record.Receipt.UpstreamID
		default:
			// A manually reconciled statement has no successful SDK receipt.
			return time.Time{}, nil
		}
		if r.AgentGateway == nil {
			return time.Now().Add(5 * time.Second), domain.ErrUnavailable
		}
		ackCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if err := r.AgentGateway.AcknowledgeSettlement(ackCtx, ack); err != nil {
			return time.Now().Add(5 * time.Second), err
		}
		return time.Time{}, nil
	}
}

// recoverDispatch never issues a generation request. A missing binding
// leaves the hold unresolved until independent evidence arrives.
func (r *Runtime) recoverDispatch(ctx context.Context, job taskruntime.Job) (time.Time, error) {
	id, err := uuid.Parse(job.BusinessID)
	if err != nil {
		return time.Time{}, err
	}
	store := pg.New(r.DB, identity.Principal{}, nil)
	next, err := store.RecoverStale(ctx, id)
	if err != nil || !next.IsZero() {
		return next, err
	}
	d, err := store.MissingVideoTask(ctx, id)
	if err != nil || d.Attempt == uuid.Nil {
		return time.Time{}, err
	}
	if r.AgentGateway == nil {
		return time.Now().Add(time.Minute), domain.ErrUnavailable
	}
	lookup, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	task, err := r.AgentGateway.GetMediaTask(lookup, provider.MediaBinding(d))
	if err != nil {
		return time.Now().Add(time.Minute), err
	}
	if task == "" {
		return time.Time{}, nil
	}
	_, err = store.SavePending(ctx, d, domain.Receipt{Pending: true, UpstreamID: task, AgentDispatchID: id.String(), AgentAttemptID: d.Attempt.String()})
	return time.Time{}, err
}

type imageCostReader interface {
	ReadImageCost(context.Context, domain.Route, string) (domain.Usage, error)
}

func (r *Runtime) recoverImageUsage(ctx context.Context, job taskruntime.Job) (time.Time, error) {
	id, err := uuid.Parse(job.BusinessID)
	if err != nil {
		return time.Time{}, err
	}
	reader, ok := r.Provider.(imageCostReader)
	if !ok {
		return time.Time{}, nil
	}
	store := pg.New(r.DB, identity.Principal{ID: uuid.NameSpaceOID}, func(context.Context, *gorm.DB, identity.Principal, uuid.UUID, uuid.UUID, bool) error {
		return nil
	}).WithHeatmapInvalidator(r.HeatmapCache)
	attempt, route, reference, err := store.PendingImageUsage(ctx, id)
	if err != nil || attempt == uuid.Nil {
		return time.Time{}, err
	}
	usage, err := reader.ReadImageCost(ctx, route, reference)
	if errors.Is(err, domain.ErrUnavailable) {
		return time.Time{}, nil
	}
	if errors.Is(err, domain.ErrUnknown) {
		return time.Now().Add(time.Minute), nil
	}
	if err != nil {
		return time.Time{}, err
	}
	_, err = store.Reconcile(ctx, pg.Reconciliation{
		Request: id, Attempt: attempt, Reference: reference, Reason: "original supplier generation receipt", Usage: &usage,
	})
	if errors.Is(err, domain.ErrConflict) {
		// A concurrent reconciliation may have finished while the read was in flight.
		pending, _, _, readErr := store.PendingImageUsage(ctx, id)
		if readErr == nil && pending == uuid.Nil {
			return time.Time{}, nil
		}
	}
	return time.Time{}, err
}
