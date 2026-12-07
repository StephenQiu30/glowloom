package aigateway

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// RegisterWorker reuses Go Execution leases for dispatch and evidence-only settlement.
func (r *Runtime) RegisterWorker(handlers map[string]taskruntime.Handler) {
	handlers[pg.OnboardingKind] = r.onboard
	handlers[pg.ImageUsageKind] = r.recoverImageUsage
	handlers["ai.recover"] = func(ctx context.Context, job taskruntime.Job) (time.Time, error) {
		id, err := uuid.Parse(job.BusinessID)
		if err != nil {
			return time.Time{}, err
		}
		return pg.New(r.DB, identity.Principal{}, nil).RecoverStale(ctx, id)
	}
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
		_, err = pg.New(r.DB, identity.Principal{}, nil).WithHeatmapInvalidator(r.HeatmapCache).Settle(ctx, id)
		if errors.Is(err, domain.ErrFunds) || errors.Is(err, domain.ErrBudget) {
			return time.Now().Add(time.Minute), nil
		}
		if err != nil {
			return time.Now().Add(time.Second), err
		}
		return time.Time{}, nil
	}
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
