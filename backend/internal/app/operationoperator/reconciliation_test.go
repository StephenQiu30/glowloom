package operationoperator

import (
	"bytes"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	billingpg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/adapter/postgres"
	operationpg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/postgres"
)

func legacyReportFixture() (report, providerEvidence) {
	op, project, credential, callID, reserve := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	dispatch := time.Date(2026, time.November, 13, 9, 18, 51, 225909000, time.UTC)
	row := report{
		OperationID: op, ProjectID: project, CredentialID: credential, ProviderModel: "fixture-model",
		RequestKey: "frozen-local-key", Status: "manual", FailureCode: "provider_invalid_parameters", ReservationID: reserve,
		Calls: []operationpg.LegacyProviderCall{{
			ID: callID, Action: "submit", ProviderKey: "original-provider", RequestKey: "frozen-local-key",
			DispatchStartedAt: &dispatch, Outcome: "unknown", State: "unknown", Attempt: 1,
		}},
		Reservations: []billingpg.LegacyReservation{{
			ID: reserve, ProjectID: project, OperationID: op, AmountMicros: 200000, Status: "held",
			Ledger: []billingpg.LegacyLedgerEntry{{EntryType: "reserve", AmountMicros: 200000}},
		}},
	}
	evidence := providerEvidence{
		OperationID: op, CallID: callID, CredentialID: credential, LocalRequestKey: row.RequestKey,
		ProviderKey: "original-provider", ProviderModel: row.ProviderModel, DispatchStartedAt: dispatch,
		ProviderRequestID: "upstream-original-request", ResultReference: "tls-record/one", ReviewReference: "review/one",
		BindingReference: "independent-cross-reference/one", BillingReference: "supplier-confirmation/one",
		Result: "rejected_before_execution", Billing: "confirmed_no_charge",
	}
	return row, evidence
}

func TestLegacyReconciliationRequiresIndependentBindingAndNoChargeEvidence(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*report, *providerEvidence)
		want   string
	}{
		{"reviewed_rejected_unbilled", func(*report, *providerEvidence) {}, "ready_for_admin_no_charge_resolution"},
		{"provider_id_matches", func(r *report, e *providerEvidence) {
			r.Calls[0].ProviderRequestID = e.ProviderRequestID
			e.BindingReference = ""
		}, "ready_for_admin_no_charge_resolution"},
		{"time_only", func(_ *report, e *providerEvidence) { e.BindingReference = "" }, ""},
		{"wrong_original_account", func(_ *report, e *providerEvidence) { e.CredentialID = uuid.New() }, ""},
		{"different_dispatch", func(_ *report, e *providerEvidence) { e.DispatchStartedAt = e.DispatchStartedAt.Add(time.Millisecond) }, ""},
		{"known_id_conflicts", func(r *report, _ *providerEvidence) { r.Calls[0].ProviderRequestID = "another-id" }, ""},
		{"unknown_billing", func(_ *report, e *providerEvidence) { e.Billing, e.BillingReference = "unknown", "" }, "supplier_result_or_billing_inconclusive"},
		{"executed", func(_ *report, e *providerEvidence) { e.Result, e.Billing = "executed", "charged" }, "verified_supplier_result_requires_billing_review"},
		{"ledger_conflicts", func(r *report, _ *providerEvidence) {
			r.Reservations[0].Ledger = append(r.Reservations[0].Ledger, billingpg.LegacyLedgerEntry{EntryType: "release", AmountMicros: 200000})
		}, "budget_review_required"},
		{"prior_media_receipt", func(r *report, _ *providerEvidence) { r.HasMediaReceipt = true }, "execution_or_multiple_calls_review_required"},
		{"prior_manual_decision", func(r *report, _ *providerEvidence) { r.HasManualDecision = true }, "existing_manual_decision_requires_review"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			row, evidence := legacyReportFixture()
			tc.change(&row, &evidence)
			rows := []report{row}
			err := reconcile(rows, map[uuid.UUID]providerEvidence{row.OperationID: evidence})
			if tc.want == "" {
				require.Error(t, err)
				return
			}
			require.NoError(t, err)
			require.Equal(t, tc.want, rows[0].Decision)
		})
	}

	row, _ := legacyReportFixture()
	rows := []report{row}
	require.NoError(t, reconcile(rows, nil))
	require.Equal(t, "original_supplier_evidence_required", rows[0].Decision)
	require.Nil(t, rows[0].SupplierEvidence)
}

func TestLegacyEvidenceRejectsSupplierIDOrBindingReuse(t *testing.T) {
	row, evidence := legacyReportFixture()
	otherRow, other := legacyReportFixture()
	selected := map[uuid.UUID]bool{row.OperationID: true, otherRow.OperationID: true}
	read := func(entries ...providerEvidence) error {
		t.Helper()
		data, err := json.Marshal(map[string]any{"version": 1, "entries": entries})
		require.NoError(t, err)
		_, err = decodeEvidence(bytes.NewReader(data), selected)
		return err
	}
	require.NoError(t, read(evidence))
	require.Error(t, read(evidence, other))
	other.ProviderRequestID = "other-upstream-id"
	require.Error(t, read(evidence, other))
	other.BindingReference = "independent-cross-reference/two"
	require.NoError(t, read(evidence, other))
	other.BillingReference = ""
	require.Error(t, read(evidence, other))
	other.Billing = "charged"
	other.BillingReference = "supplier-confirmation/two"
	require.Error(t, read(evidence, other))

	otherRow.Calls[0].ProviderRequestID = evidence.ProviderRequestID
	rows := []report{row, otherRow}
	require.Error(t, reconcile(rows, map[uuid.UUID]providerEvidence{row.OperationID: evidence}))
}

func TestTLSCandidatesKeepNearConcurrentOperationsUnresolved(t *testing.T) {
	first, evidence := legacyReportFixture()
	second, _ := legacyReportFixture()
	second.CredentialID = first.CredentialID
	nearby := evidence.DispatchStartedAt.Add(850 * time.Millisecond)
	second.Calls[0].DispatchStartedAt = &nearby
	export := tlsExport{CredentialID: first.CredentialID, Requests: []tlsCandidate{
		{RequestID: "first", Model: first.ProviderModel, RequestStartedAt: evidence.DispatchStartedAt, ResultReference: "tls/first"},
		{RequestID: "second", Model: second.ProviderModel, RequestStartedAt: nearby, ResultReference: "tls/second"},
		{RequestID: "out-of-window", Model: first.ProviderModel, RequestStartedAt: nearby.Add(time.Minute), ResultReference: "tls/other"},
	}}
	rows := []report{first, second}
	require.NoError(t, addTLSCandidates(rows, export))
	require.NoError(t, reconcile(rows, nil))
	for _, row := range rows {
		require.Len(t, row.TLSCandidates, 2)
		require.Equal(t, "original_supplier_evidence_required", row.Decision)
	}
	first.Calls[0].ProviderRequestID = "first"
	rows = []report{first}
	require.NoError(t, addTLSCandidates(rows, export))
	require.Equal(t, []tlsCandidate{export.Requests[0]}, rows[0].TLSCandidates)
}
