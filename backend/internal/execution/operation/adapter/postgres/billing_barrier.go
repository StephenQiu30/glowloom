package postgres

import (
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// Consumption identity excludes editable input, model, revision and request key.
const billingTargetSQL = `CASE WHEN o.source_context IS NOT NULL THEN
 'canvas/'||(o.source_context->>'canvas_id')||'/'||(o.source_context->>'node_id')||'/'||
 CASE WHEN (o.source_context->>'shot_id') IS NOT NULL THEN 'shot/'||(o.source_context->>'shot_id') ELSE COALESCE(o.source_context->>'row_id','') END
 WHEN o.target_id IS NOT NULL THEN COALESCE(o.target_type,'')||'/'||o.target_id::text||'/'||COALESCE(o.target_key,'') ELSE '' END`

func billingTarget(op domain.Operation) string {
	if op.Source != nil {
		slot := ""
		if op.Source.RowID != nil {
			slot = op.Source.RowID.String()
		} else if op.Source.ShotID != nil {
			slot = "shot/" + op.Source.ShotID.String()
		}
		return "canvas/" + op.Source.CanvasID.String() + "/" + op.Source.NodeID.String() + "/" + slot
	}
	if op.TargetID != nil {
		slot := ""
		if op.TargetKey != nil {
			slot = *op.TargetKey
		}
		return op.TargetType + "/" + op.TargetID.String() + "/" + slot
	}
	return ""
}

func lockBillingAdmission(tx *gorm.DB, projectID uuid.UUID) error {
	return advisoryLockByHash(tx, "billing-admission/"+projectID.String())
}

func (s *Store) checkBillingBarrier(tx *gorm.DB, op domain.Operation) error {
	key := billingTarget(op)
	if key == "" {
		return nil
	}
	// Serialize admission within a project before taking target keys. This also
	// makes batches with overlapping target sets deadlock-free.
	if err := lockBillingAdmission(tx, op.ProjectID); err != nil {
		return err
	}
	if err := advisoryLockByHash(tx, "billing-target/"+op.ProjectID.String()+"/"+key); err != nil {
		return err
	}
	var candidates []struct {
		ID     uuid.UUID
		Status domain.Status
	}
	err := tx.Table("operation.operation o").
		Select("o.id, o.status").
		Where("o.project_id = ? AND o.id <> ? AND NOT o.is_delete AND ("+billingTargetSQL+") = ?", op.ProjectID, op.ID, key).
		Where("o.status NOT IN ? OR EXISTS(SELECT 1 FROM billing.reservation r WHERE r.project_id=o.project_id AND r.operation_id=o.id AND NOT r.is_delete) OR o.settled_micros IS NOT NULL OR EXISTS(SELECT 1 FROM billing.ledger_entry l WHERE l.project_id=o.project_id AND l.operation_id=o.id AND NOT l.is_delete) OR EXISTS(SELECT 1 FROM operation.provider_call c WHERE c.project_id=o.project_id AND c.operation_id=o.id AND c.dispatch_started_at IS NOT NULL AND NOT c.is_delete)", []string{"draft", "quoted", "expired"}).
		Order("o.id").
		Scan(&candidates).Error
	if err != nil {
		return fmt.Errorf("check original consumption: %w", err)
	}
	for _, candidate := range candidates {
		facts, err := s.readBillingFacts(tx, op.ProjectID, candidate.ID, candidate.Status, nil)
		if err != nil {
			return err
		}
		if application.ConsumptionNeedsReview(facts) {
			return application.ErrPendingConsumption
		}
	}

	return nil
}

func (s *Store) checkStoredBillingBarrier(tx *gorm.DB, projectID, id uuid.UUID) error {
	var row struct {
		TargetType string
		TargetID   *uuid.UUID
		TargetKey  *string
		Source     platformdb.JSONB
	}
	r := tx.Table("operation.operation").
		Select("target_type, target_id, target_key, source_context AS source").
		Where("id = ? AND project_id = ? AND NOT is_delete", id, projectID).
		Scan(&row)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return ErrNotFound
	}
	op := domain.Operation{ID: id, ProjectID: projectID, TargetType: row.TargetType, TargetID: row.TargetID, TargetKey: row.TargetKey}
	if len(row.Source) > 0 {
		var source domain.CanvasSource
		if json.Unmarshal(row.Source, &source) != nil || !source.Valid() {
			return application.ErrProviderCallConflict
		}
		op.Source = &source
	}
	return s.checkBillingBarrier(tx, op)
}
