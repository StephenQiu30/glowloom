package operationoperator

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/google/uuid"

	billingpg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/adapter/postgres"
	operationpg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/postgres"
)

type report struct {
	OperationID         uuid.UUID                        `json:"operation_id"`
	ProjectID           uuid.UUID                        `json:"project_id"`
	CredentialID        uuid.UUID                        `json:"credential_binding_id"`
	ProviderModel       string                           `json:"provider_model,omitempty"`
	RequestKey          string                           `json:"local_request_key,omitempty"`
	Status              string                           `json:"operation_status"`
	FailureCode         string                           `json:"local_failure_code,omitempty"`
	SettledMicros       *int64                           `json:"settled_micros,omitempty"`
	ReservationID       uuid.UUID                        `json:"reservation_id"`
	Reservations        []billingpg.LegacyReservation    `json:"reservations"`
	Calls               []operationpg.LegacyProviderCall `json:"calls"`
	HasResult           bool                             `json:"has_provider_result"`
	HasOutput           bool                             `json:"has_output"`
	HasArtifactDelivery bool                             `json:"has_artifact_delivery"`
	HasMediaReceipt     bool                             `json:"has_media_receipt"`
	HasManualDecision   bool                             `json:"has_manual_decision"`
	TLSCandidates       []tlsCandidate                   `json:"tls_candidates,omitempty"`
	SupplierEvidence    *providerEvidence                `json:"reviewed_supplier_evidence,omitempty"`
	Decision            string                           `json:"decision"`
}

type providerEvidence struct {
	OperationID       uuid.UUID `json:"operation_id"`
	CallID            uuid.UUID `json:"call_id"`
	CredentialID      uuid.UUID `json:"credential_binding_id"`
	LocalRequestKey   string    `json:"local_request_key"`
	ProviderKey       string    `json:"provider_key"`
	ProviderModel     string    `json:"provider_model"`
	DispatchStartedAt time.Time `json:"dispatch_started_at"`
	ProviderRequestID string    `json:"provider_request_id"`
	ResultReference   string    `json:"result_reference"`
	ReviewReference   string    `json:"review_reference"`
	BindingReference  string    `json:"binding_reference,omitempty"`
	BillingReference  string    `json:"billing_reference,omitempty"`
	Result            string    `json:"result"`
	Billing           string    `json:"billing"`
}

func readEvidence(path string, selected map[uuid.UUID]bool) (map[uuid.UUID]providerEvidence, error) {
	if path == "" {
		return nil, nil
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("open reviewed supplier evidence: %w", err)
	}
	defer func() { _ = file.Close() }()
	return decodeEvidence(file, selected)
}

func decodeEvidence(reader io.Reader, selected map[uuid.UUID]bool) (map[uuid.UUID]providerEvidence, error) {
	const limit = 256 << 10
	raw, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if err != nil || len(raw) > limit {
		return nil, errors.New("reviewed supplier evidence unreadable or too large")
	}
	var batch struct {
		Version int                `json:"version"`
		Entries []providerEvidence `json:"entries"`
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&batch); err != nil {
		return nil, fmt.Errorf("decode reviewed supplier evidence: %w", err)
	}
	if batch.Version != 1 || len(batch.Entries) == 0 || len(batch.Entries) > len(selected) || decoder.Decode(new(any)) != io.EOF {
		return nil, errors.New("invalid reviewed supplier evidence envelope")
	}
	result := make(map[uuid.UUID]providerEvidence, len(batch.Entries))
	providerIDs := map[string]bool{}
	bindingRefs := map[string]bool{}
	for _, entry := range batch.Entries {
		id := entry.OperationID
		if !selected[id] || result[id].OperationID != uuid.Nil || providerIDs[entry.ProviderRequestID] ||
			(entry.BindingReference != "" && bindingRefs[entry.BindingReference]) || !entry.valid() {
			return nil, fmt.Errorf("invalid or duplicate reviewed supplier evidence for Operation %s", id)
		}
		result[id] = entry
		providerIDs[entry.ProviderRequestID] = true
		bindingRefs[entry.BindingReference] = true
	}
	return result, nil
}

func (e providerEvidence) valid() bool {
	for _, value := range []string{e.LocalRequestKey, e.ProviderKey, e.ProviderModel, e.ProviderRequestID,
		e.ResultReference, e.ReviewReference, e.BindingReference, e.BillingReference} {
		if strings.TrimSpace(value) != value || len(value) > 256 || strings.ContainsAny(value, "\r\n\x00") {
			return false
		}
	}
	if e.CallID == uuid.Nil || e.CredentialID == uuid.Nil || e.DispatchStartedAt.IsZero() ||
		e.LocalRequestKey == "" || e.ProviderKey == "" || e.ProviderModel == "" || e.ProviderRequestID == "" ||
		e.ResultReference == "" || e.ReviewReference == "" {
		return false
	}
	switch e.Billing {
	case "confirmed_no_charge", "charged":
		if e.BillingReference == "" {
			return false
		}
	case "unknown":
	default:
		return false
	}
	switch e.Result {
	case "rejected_before_execution", "executed", "unknown":
		return e.Result != "rejected_before_execution" || e.Billing != "charged"
	default:
		return false
	}
}

func reconcile(rows []report, evidence map[uuid.UUID]providerEvidence) error {
	owners := make(map[string]uuid.UUID)
	for _, row := range rows {
		for _, call := range row.Calls {
			if call.ProviderRequestID == "" {
				continue
			}
			owner, exists := owners[call.ProviderRequestID]
			if exists && owner != row.OperationID {
				return errors.New("a supplier request ID belongs to more than one selected Operation")
			}
			owners[call.ProviderRequestID] = row.OperationID
		}
	}
	for i := range rows {
		row := &rows[i]
		if entry, found := evidence[row.OperationID]; found {
			owner := owners[entry.ProviderRequestID]
			if (owner != uuid.Nil && owner != row.OperationID) || !row.matches(entry) {
				return fmt.Errorf("reviewed supplier evidence does not match original submission for Operation %s", row.OperationID)
			}
			row.SupplierEvidence = &entry
		}
		row.Decision = row.decision()
	}
	return nil
}

func (r report) matches(entry providerEvidence) bool {
	if len(r.Calls) != 1 || r.CredentialID != entry.CredentialID || r.ProviderModel != entry.ProviderModel {
		return false
	}
	call := r.Calls[0]
	if call.Action != "submit" || call.ID != entry.CallID || call.RequestKey != entry.LocalRequestKey ||
		r.RequestKey != entry.LocalRequestKey || call.ProviderKey != entry.ProviderKey || call.DispatchStartedAt == nil || !call.DispatchStartedAt.Equal(entry.DispatchStartedAt) {
		return false
	}
	if call.ProviderRequestID != "" {
		return call.ProviderRequestID == entry.ProviderRequestID
	}
	// Without a stored supplier ID, the operator must attest to an independent
	// one-to-one link. The local dispatch key and timestamp alone cannot establish it.
	return entry.BindingReference != ""
}

func (r report) decision() string {
	switch {
	case r.Status == "not_found":
		return "operation_not_found"
	case r.Status != "manual":
		return "outside_manual_reconciliation"
	case !r.consistentHold():
		return "budget_review_required"
	case r.HasResult || r.HasOutput || r.HasArtifactDelivery || r.HasMediaReceipt || len(r.Calls) != 1:
		return "execution_or_multiple_calls_review_required"
	}
	call := r.Calls[0]
	if call.Action != "submit" || call.DispatchStartedAt == nil || call.ProviderTaskID != "" || call.HasReceipt || call.HasUsage ||
		(call.HTTPStatus != nil && *call.HTTPStatus >= 200 && *call.HTTPStatus < 300) ||
		call.SupplierObservation || call.CostMicros != nil ||
		(call.Outcome != "unknown" && call.Outcome != "error") ||
		(call.State != "" && call.State != "unknown" && call.State != "rejected") {
		return "execution_or_multiple_calls_review_required"
	}
	evidence := r.SupplierEvidence
	switch {
	case evidence == nil:
		return "original_supplier_evidence_required"
	case evidence.Result == "executed" || evidence.Billing == "charged":
		return "verified_supplier_result_requires_billing_review"
	case evidence.Result != "rejected_before_execution" || evidence.Billing != "confirmed_no_charge":
		return "supplier_result_or_billing_inconclusive"
	case r.HasManualDecision:
		return "existing_manual_decision_requires_review"
	default:
		return "ready_for_admin_no_charge_resolution"
	}
}

func (r report) consistentHold() bool {
	if len(r.Reservations) != 1 || r.ReservationID == uuid.Nil || r.SettledMicros != nil {
		return false
	}
	hold := r.Reservations[0]
	if hold.ID != r.ReservationID || hold.ProjectID != r.ProjectID || hold.OperationID != r.OperationID ||
		hold.Status != "held" || hold.ClosedAt != nil || len(hold.Ledger) != 1 {
		return false
	}
	entry := hold.Ledger[0]
	return entry.EntryType == "reserve" && entry.AmountMicros == hold.AmountMicros
}
