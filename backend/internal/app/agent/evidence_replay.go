package agent

import (
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
)

// verifyToolReplay protects both retries and the receipt lookup after a restart.
func verifyToolReplay(tx *gorm.DB, a domain.Authority, receipt domain.CallReceipt) error {
	if receipt.Name == resultReferenceTool {
		var original resultMatch
		if json.Unmarshal(receipt.Result, &original) != nil {
			return domain.ErrInvalid
		}
		if original.Reference != nil {
			return verifyImageReference(tx.Statement.Context, tx, a.Scope, a.RootRunID, *original.Reference)
		}
		return nil
	}
	if receipt.Name != evidence.SearchTool && receipt.Name != evidence.ReadTool {
		return nil
	}
	if err := authorizeEvidence(tx.Statement.Context, tx, a.Scope); err != nil {
		return err
	}
	var original evidence.Result
	if err := json.Unmarshal(receipt.Result, &original); err != nil {
		return domain.ErrInvalid
	}
	if len(original.Items) == 0 {
		return nil
	}
	s := a.Scope
	err := evidencepg.VerifyModelReceipts(tx, s.ActorID, s.OrgID, s.ScopeID, s.ProjectID, a.SessionID, []uuid.UUID{receipt.ReceiptID})
	if errors.Is(err, evidencepg.ErrStale) {
		return domain.ErrConflict
	}
	return err
}
