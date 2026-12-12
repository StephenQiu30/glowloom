package postgres

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// LegacyOperation is the local identity and accounting reference of a historical submission.
type LegacyOperation struct {
	ID                    uuid.UUID
	ProjectID             uuid.UUID
	ModelProfileVersionID uuid.UUID
	ReservationID         uuid.UUID
	ProviderRequestKey    string
	Status                string
	FailureCode           string
	SettledMicros         *int64
}

// LegacyProviderCall contains safe evidence metadata only.
type LegacyProviderCall struct {
	ID                  uuid.UUID  `json:"call_id"`
	RequestKey          string     `json:"request_key,omitempty"`
	Action              string     `json:"action"`
	ProviderKey         string     `json:"provider_key"`
	Attempt             int        `json:"attempt"`
	RecordedAt          time.Time  `json:"recorded_at"`
	DispatchStartedAt   *time.Time `json:"dispatch_started_at,omitempty"`
	Outcome             string     `json:"outcome"`
	State               string     `json:"state,omitempty"`
	HTTPStatus          *int       `json:"http_status,omitempty"`
	ProviderRequestID   string     `json:"provider_request_id,omitempty"`
	ProviderTaskID      string     `json:"provider_task_id,omitempty"`
	CostMicros          *int64     `json:"cost_micros,omitempty"`
	SupplierObservation bool       `json:"supplier_observation"`
	HasUsage            bool       `json:"has_usage"`
	HasReceipt          bool       `json:"has_receipt"`
}

// LegacyOperationEvidence reports the locally retained evidence of a single old operation.
type LegacyOperationEvidence struct {
	Operation           LegacyOperation
	CredentialID        uuid.UUID
	Calls               []LegacyProviderCall
	HasResult           bool
	HasOutput           bool
	HasArtifactDelivery bool
	HasManualDecision   bool
}

// ReadLegacyOperationEvidence reads only Operation-owned tables in the caller's snapshot.
func ReadLegacyOperationEvidence(tx *gorm.DB, id uuid.UUID) (LegacyOperationEvidence, error) {
	var e LegacyOperationEvidence
	if err := tx.Table("operation.operation").Where(map[string]any{"id": id, "is_delete": false}).Take(&e.Operation).Error; err != nil {
		return e, err
	}
	var credentials []uuid.UUID
	if err := tx.Table("operation.provider_credential_binding").Where("operation_id = ?", id).Pluck("credential_id", &credentials).Error; err != nil {
		return e, err
	}
	if len(credentials) == 1 {
		e.CredentialID = credentials[0]
	}
	var rows []struct {
		LegacyProviderCall
		CreateTime      time.Time
		ResponseSummary json.RawMessage
		Usage           json.RawMessage
		Receipt         json.RawMessage
	}
	if err := tx.Table("operation.provider_call").
		Select("id", "request_key", "action", "provider_key", "attempt", "create_time", "dispatch_started_at",
			"outcome", "http_status", "provider_task_id", "cost_micros", "response_summary", "usage", "receipt").
		Where(map[string]any{"operation_id": id, "project_id": e.Operation.ProjectID, "is_delete": false}).
		Order("create_time, id").Find(&rows).Error; err != nil {
		return e, err
	}
	e.Calls = make([]LegacyProviderCall, 0, len(rows))
	for _, row := range rows {
		call := row.LegacyProviderCall
		var summary struct {
			ProviderRequestID string          `json:"provider_request_id"`
			State             string          `json:"state"`
			Observation       json.RawMessage `json:"supplier_observation"`
		}
		if len(row.ResponseSummary) > 0 {
			if err := json.Unmarshal(row.ResponseSummary, &summary); err != nil {
				return e, fmt.Errorf("read supplier call %s summary: %w", call.ID, err)
			}
		}
		call.RecordedAt = row.CreateTime
		call.ProviderRequestID, call.State = summary.ProviderRequestID, summary.State
		call.SupplierObservation = len(summary.Observation) > 0
		call.HasUsage, call.HasReceipt = len(row.Usage) > 0, len(row.Receipt) > 0
		e.Calls = append(e.Calls, call)
	}
	for _, check := range []struct {
		table string
		match map[string]any
		found *bool
	}{
		{"operation.provider_result", map[string]any{"operation_id": id}, &e.HasResult},
		{"operation.operation_output", map[string]any{"operation_id": id, "is_delete": false}, &e.HasOutput},
		{"operation.provider_artifact_delivery", map[string]any{"operation_id": id}, &e.HasArtifactDelivery},
		{"operation.operation_event", map[string]any{"operation_id": id, "reason": manualNotExecutedReason, "to_status": "manual", "is_delete": false}, &e.HasManualDecision},
	} {
		var hits []uuid.UUID
		if err := tx.Table(check.table).Where(check.match).Limit(1).Pluck("operation_id", &hits).Error; err != nil {
			return e, err
		}
		*check.found = len(hits) > 0
	}
	return e, nil
}
