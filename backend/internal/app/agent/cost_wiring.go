package agent

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgagent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
)

// NewBusinessStore binds Agent's consumer ports to the owning adapters.
func NewBusinessStore(db *gorm.DB, access func(*gorm.DB) app.ControlAccess, now func() time.Time) *pgagent.Store {
	return pgagent.NewStore(db, access, now, pggateway.AgentCostProjection).WithWalletAvailability(func(tx *gorm.DB, a domain.Admission) (int64, error) {
		credits, err := pggateway.AvailableCredits(tx.Statement.Context, tx, a.Scope.ScopeID, a.Scope.ActorID, a.Scope.ProjectID, a.RootRunID)
		if err != nil {
			return 0, err
		}
		return min(max(credits, 0), 9007199254740991/billing.MicrosPerCredit) * billing.MicrosPerCredit, nil
	}).WithGoalSource(pgcanvas.LiveGoalNode).WithCreativeBrief(validateProduct)
}

// BindOperationCostInTransaction records the original run-owned execution for a receipt.
func BindOperationCostInTransaction(tx *gorm.DB, receipt, request uuid.UUID) error {
	if tx == nil || receipt == uuid.Nil || request == uuid.Nil {
		return domain.ErrInvalid
	}
	bound, err := pggateway.BindAgentIntent(tx.Statement.Context, tx, receipt, request)
	if err != nil {
		return err
	}
	if !bound {
		return domain.ErrConflict
	}
	return nil
}

// CompleteCallInTransaction commits a receipt with the Gateway's original accounting facts.
func CompleteCallInTransaction(tx *gorm.DB, id uuid.UUID, result domain.CallResult) (domain.CallReceipt, error) {
	return NewBusinessStore(tx, nil, time.Now).CompleteCall(tx, id, result)
}
