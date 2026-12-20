package agent

import (
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
)

// verifyToolReplay protects both retries and the receipt lookup after a restart.
func (b *Boundary) verifyToolReplay(tx *gorm.DB, a domain.Authority, receipt domain.CallReceipt) error {
	if receipt.Name == "canvas_selection_read" {
		var original struct {
			Selection canvasSelection `json:"selection"`
		}
		if json.Unmarshal(receipt.Result, &original) != nil {
			return domain.ErrInvalid
		}
		pin := original.Selection
		if a.Scope.CanvasID == nil || pin.CanvasID != *a.Scope.CanvasID || len(pin.NodeIDs) == 0 {
			return domain.ErrNotFound
		}
		current, err := b.production(tx).LoadYjs(tx.Statement.Context, app.Principal(a.Scope), pin.CanvasID)
		if err != nil {
			return businessError(err)
		}
		if current.Document.ProjectID != a.Scope.ProjectID {
			return domain.ErrNotFound
		}
		if int64(pin.Revision) != current.CommandDocument.Revision || int64(pin.CommitSeq) != int64(current.CommitSeq) {
			return domain.ErrConflict
		}
		return nil
	}
	if receipt.Name == "media_reference_inspect" || receipt.Name == "media_image_inspect" {
		return verifyMediaReplay(tx, a.Scope, receipt)
	}
	if receipt.Name == productReadTool {
		var original struct {
			ID uuid.UUID `json:"id"`
		}
		if json.Unmarshal(receipt.Result, &original) != nil || original.ID == uuid.Nil {
			return domain.ErrInvalid
		}
		return validateProduct(tx.Statement.Context, tx, a.Scope, original.ID)
	}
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
	var original struct {
		evidence.Result
		Revision string `json:"occurrence_revision"`
	}
	if err := json.Unmarshal(receipt.Result, &original); err != nil {
		return domain.ErrInvalid
	}
	if len(original.Items) == 0 && original.Revision == "" {
		return nil
	}
	s := a.Scope
	err := evidencepg.VerifyModelReceipts(tx, s.ActorID, s.OrgID, s.ScopeID, s.ProjectID, a.SessionID, []uuid.UUID{receipt.ReceiptID})
	if errors.Is(err, evidencepg.ErrStale) {
		return domain.ErrConflict
	}
	return err
}
