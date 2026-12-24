package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type reuseSourceIdentity struct {
	ID          uuid.UUID
	ProjectID   uuid.UUID
	SourceID    uuid.UUID
	InputHash   string
	OutputCount int32
}

type reusableOutput struct {
	ID               uuid.UUID
	SeqNo            int32
	Kind             string
	MediaAssetID     *uuid.UUID
	JSONPayload      platformdb.JSONB
	ModerationStatus string
	ModerationReason *string
	IsDelete         bool
}

// ReadReuseSourceAvailable checks the frozen reuse source, every output, and
// linked media under row locks. Confirmation must call it inside its own write
// transaction so those locks remain held through reservation and status write.
func (s *Store) ReadReuseSourceAvailable(ctx context.Context, actor identityapp.Principal, quoted domain.Operation) (bool, error) {
	if s == nil || s.db == nil {
		return false, ErrUnavailable
	}
	if err := quoted.Validate(); err != nil {
		return false, err
	}
	if quoted.Status != domain.StatusQuoted || quoted.Origin == "upload" {
		return false, domain.ErrQuoteNotConfirmable
	}
	var available bool
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireProject(tx, actor, quoted.ProjectID, false); err != nil {
			return err
		}
		var project int
		result := tx.Table("workspace.project").
			Select("1").
			Where("id = ? AND org_id = ? AND status = ? AND NOT is_delete", quoted.ProjectID, actor.OrgID, "active").
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&project)
		if result.Error != nil {
			return fmt.Errorf("lock reuse project: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrNotFound
		}
		if quoted.ReusedFromID == nil {
			available = true
			return nil
		}
		var err error
		_, available, err = s.lockReusableSourceOutputs(tx, reuseSourceIdentity{
			ID: quoted.ID, ProjectID: quoted.ProjectID,
			SourceID: *quoted.ReusedFromID, InputHash: quoted.InputHash,
			OutputCount: quoted.OutputCount,
		})
		return err
	})
	if err != nil {
		return false, fmt.Errorf("read reuse source availability: %w", err)
	}
	return available, nil
}

func reusableModeration(status string) bool { return status == "passed" || status == "skipped" }

// lockReusableSourceOutputs holds the source, every output, and linked media
// until the caller's transaction ends. A source row UPDATE lock also blocks
// concurrent output inserts through its foreign key.
func (s *Store) lockReusableSourceOutputs(tx *gorm.DB, identity reuseSourceIdentity) ([]reusableOutput, bool, error) {
	if identity.ID == uuid.Nil || identity.ProjectID == uuid.Nil ||
		identity.SourceID == uuid.Nil || identity.SourceID == identity.ID ||
		identity.InputHash == "" || identity.OutputCount < 1 {
		return nil, false, nil
	}
	var source struct{ OutputCount int32 }
	result := tx.Table("operation.operation").
		Select("output_count").
		Where("id = ? AND project_id = ? AND input_hash = ? AND origin <> ? AND status = ? AND NOT is_delete",
			identity.SourceID, identity.ProjectID, identity.InputHash, "agent", "completed").
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&source)
	if result.Error != nil {
		return nil, false, fmt.Errorf("lock reuse source: %w", result.Error)
	}
	if result.RowsAffected != 1 || source.OutputCount != identity.OutputCount {
		return nil, false, nil
	}
	var outputs []reusableOutput
	result = tx.Table("operation.operation_output").
		Select("id, seq_no, kind, media_asset_id, json_payload, moderation_status, moderation_reason, is_delete").
		Where("project_id = ? AND operation_id = ?", identity.ProjectID, identity.SourceID).
		Order("seq_no").
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&outputs)
	if result.Error != nil {
		return nil, false, fmt.Errorf("lock reuse outputs: %w", result.Error)
	}
	if len(outputs) != int(identity.OutputCount) {
		return nil, false, nil
	}
	var assetIDs []uuid.UUID
	for index, output := range outputs {
		if output.IsDelete || output.SeqNo != int32(index) ||
			!reusableModeration(output.ModerationStatus) {
			return nil, false, nil
		}
		switch output.Kind {
		case "json":
			if len(output.JSONPayload) == 0 || output.MediaAssetID != nil {
				return nil, false, nil
			}
		case "media":
			if output.MediaAssetID == nil || len(output.JSONPayload) != 0 {
				return nil, false, nil
			}
			assetIDs = append(assetIDs, *output.MediaAssetID)
		default:
			return nil, false, nil
		}
	}
	if len(assetIDs) == 0 {
		return outputs, true, nil
	}
	reader, err := s.deliveryMedia(tx)
	if err != nil {
		return nil, false, err
	}
	assets, err := reader.LockDeliveryAssets(tx.Statement.Context, identity.ProjectID, assetIDs)
	if err != nil {
		return nil, false, err
	}
	for _, id := range assetIDs {
		if !assets[id].Reusable {
			return nil, false, nil
		}
	}
	return outputs, true, nil
}
