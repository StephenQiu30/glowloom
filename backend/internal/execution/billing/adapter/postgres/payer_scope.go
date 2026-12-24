package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
)

// walletPayerForReserve consumes metadata read by Operation from the exact accepted
// Creation input in this funding transaction. It does not authorize a reservation;
// Reserve's existing project authorization and the caller's Guard remain mandatory.
func walletPayerForReserve(tx *gorm.DB, input application.ReserveInput) (uuid.UUID, error) {
	owner, err := readRuntimeOwner(tx)
	if err != nil {
		return uuid.Nil, err
	}
	if owner != "execution" {
		return walletPayer(tx, input.ProjectID)
	}
	if input.SourceScopeID == uuid.Nil || input.SourceScopeID != input.Actor.ScopeID {
		return uuid.Nil, domain.ErrWalletPayerChanged
	}
	return localWalletPayer(tx, input.ProjectID, input.SourceScopeID)
}

// localWalletPayer preserves the old mapping-first/account-fallback behavior using
// only Billing-owned tables. The current project scope comes from Creation's
// accepted source receipt, never a Workspace SQL join or request header.
func localWalletPayer(tx *gorm.DB, project, sourceScope uuid.UUID) (uuid.UUID, error) {
	if sourceScope == uuid.Nil {
		return uuid.Nil, domain.ErrWalletPayerChanged
	}
	var row struct {
		MappedScope  *uuid.UUID
		WalletExists bool
	}
	walletExistsSub := tx.Session(&gorm.Session{NewDB: true}).
		Table("billing.wallet_account").
		Select("1").
		Where("scope_id = ?", sourceScope)
	read := tx.Table("(SELECT 1) AS one").
		Select("w.scope_id AS mapped_scope, EXISTS ? AS wallet_exists", walletExistsSub).
		Joins("LEFT JOIN billing.project_wallet AS w ON w.project_id = ?", project).
		Scan(&row)
	if read.Error != nil {
		return uuid.Nil, read.Error
	}
	if row.MappedScope != nil && *row.MappedScope != sourceScope {
		return uuid.Nil, domain.ErrWalletPayerChanged
	}
	if !row.WalletExists {
		return uuid.Nil, nil
	}
	return sourceScope, nil
}
