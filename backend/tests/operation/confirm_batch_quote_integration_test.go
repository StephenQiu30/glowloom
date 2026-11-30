package operation_test

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	pgoperation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/postgres"
	operationapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestConfirmBatchQuoteCommitsSelectedReservationsAndOneBatchEvent(t *testing.T) {
	database := operationStoreDB(t)
	actor, projectID, batchID, items := seedConfirmableBatch(t, database, 20, 30)
	result, err := operationStore(database).ConfirmBatchQuote(t.Context(), actor, operationapp.ConfirmBatchQuoteInput{
		ProjectID: projectID, BatchID: batchID, RequestID: uuid.NewString(),
		ExcludeOperationIDs: []uuid.UUID{items[1].Operation.ID},
	})
	if err != nil || result.ConfirmedCount != 1 || result.QuoteTotalMicros != 20 ||
		result.AvailableMicros != 80 || len(result.Items) != 2 {
		t.Fatalf("confirm selected batch = %+v, %v", result, err)
	}
	var batch struct {
		Status           string
		TotalCount       int32
		QuoteTotalMicros int64
		WorkflowID       *string
	}
	if err := database.Raw(`
		SELECT status, total_count, quote_total_micros, workflow_id
		FROM operation.batch WHERE id = ?::uuid
	`, batchID.String()).Scan(&batch).Error; err != nil || batch.Status != "confirmed" ||
		batch.TotalCount != 1 || batch.QuoteTotalMicros != 20 || batch.WorkflowID == nil ||
		*batch.WorkflowID != "batch/"+batchID.String() {
		t.Fatalf("confirmed batch = %+v, %v", batch, err)
	}
	var selected struct {
		Status        string
		ReservationID *uuid.UUID
		WorkflowID    *string
	}
	if err := database.Raw(`
		SELECT status, reservation_id, workflow_id FROM operation.operation WHERE id = ?::uuid
	`, items[0].Operation.ID.String()).Scan(&selected).Error; err != nil ||
		selected.Status != "confirmed" || selected.ReservationID == nil ||
		selected.WorkflowID == nil || *selected.WorkflowID != "operation/"+items[0].Operation.ID.String() {
		t.Fatalf("selected operation = %+v, %v", selected, err)
	}
	var excluded struct {
		Status      string
		FailureCode *string
	}
	if err := database.Raw(`
		SELECT status, failure_code FROM operation.operation WHERE id = ?::uuid
	`, items[1].Operation.ID.String()).Scan(&excluded).Error; err != nil ||
		excluded.Status != "expired" || excluded.FailureCode == nil || *excluded.FailureCode != "excluded_by_user" {
		t.Fatalf("excluded operation = %+v, %v", excluded, err)
	}
	var reservations, ledger, batchEvents, singleEvents, auditEvents int64
	for _, check := range []struct {
		query string
		args  []any
		count *int64
	}{
		{`SELECT count(*) FROM billing.reservation WHERE operation_id = ?::uuid`, []any{items[0].Operation.ID.String()}, &reservations},
		{`SELECT count(*) FROM billing.ledger_entry WHERE operation_id = ?::uuid AND entry_type = 'reserve'`, []any{items[0].Operation.ID.String()}, &ledger},
		{`SELECT count(*) FROM infra.outbox WHERE topic = 'glowloom.batch.confirmed.v1' AND payload->'data'->>'batch_id' = ?`, []any{batchID.String()}, &batchEvents},
		{`SELECT count(*) FROM infra.outbox WHERE topic = 'glowloom.operation.confirmed.v1' AND partition_key = ?`, []any{projectID.String()}, &singleEvents},
		{`SELECT count(*) FROM infra.outbox WHERE topic = 'glowloom.audit.recorded.v1' AND payload->'data'->>'action' = 'batch.confirmed' AND partition_key = ?`, []any{projectID.String()}, &auditEvents},
	} {
		if err := database.Raw(check.query, check.args...).Scan(check.count).Error; err != nil {
			t.Fatal(err)
		}
	}
	if reservations != 1 || ledger != 1 || batchEvents != 1 || singleEvents != 0 || auditEvents != 1 {
		t.Fatalf("batch confirmation facts: reservations=%d ledger=%d batch=%d single=%d audit=%d",
			reservations, ledger, batchEvents, singleEvents, auditEvents)
	}
}

func TestConfirmBatchQuoteKeepsAllSelectedQuotedWhenBudgetIsInsufficient(t *testing.T) {
	database := operationStoreDB(t)
	actor, projectID, batchID, items := seedConfirmableBatch(t, database, 60, 50)
	result, err := operationStore(database).ConfirmBatchQuote(t.Context(), actor,
		operationapp.ConfirmBatchQuoteInput{ProjectID: projectID, BatchID: batchID,
			RequestID: uuid.NewString()})
	if !errors.Is(err, billingdomain.ErrBudgetInsufficient) || result.ConfirmedCount != 0 || len(result.Items) != 0 {
		t.Fatalf("insufficient batch budget = %+v, %v", result, err)
	}
	for _, item := range items {
		var state struct {
			Status        string
			ReservationID *uuid.UUID
		}
		if err := database.Raw(`SELECT status, reservation_id FROM operation.operation WHERE id = ?::uuid`,
			item.Operation.ID.String()).Scan(&state).Error; err != nil ||
			state.Status != "quoted" || state.ReservationID != nil {
			t.Fatalf("selected quote after budget rejection = %+v, %v", state, err)
		}
	}
	var batchStatus string
	if err := database.Raw(`SELECT status FROM operation.batch WHERE id = ?::uuid`,
		batchID.String()).Scan(&batchStatus).Error; err != nil || batchStatus != "quoted" {
		t.Fatalf("batch after budget rejection = %s, %v", batchStatus, err)
	}
	var count int64
	if err := database.Raw(`SELECT count(*) FROM billing.reservation WHERE project_id = ?::uuid`,
		projectID.String()).Scan(&count).Error; err != nil || count != 0 {
		t.Fatalf("reservations after budget rejection = %d, %v", count, err)
	}
}

func TestConfirmBatchQuotePreservesExclusionWhenReservationRollsBack(t *testing.T) {
	database := operationStoreDB(t)
	actor, projectID, batchID, items := seedConfirmableBatch(t, database, 110, 20)
	result, err := operationStore(database).ConfirmBatchQuote(t.Context(), actor,
		operationapp.ConfirmBatchQuoteInput{ProjectID: projectID, BatchID: batchID,
			RequestID: uuid.NewString(), ExcludeOperationIDs: []uuid.UUID{items[1].Operation.ID}})
	if !errors.Is(err, billingdomain.ErrBudgetInsufficient) || result.ConfirmedCount != 0 ||
		len(result.Items) != 1 || result.Items[0].OperationID != items[1].Operation.ID ||
		result.Items[0].Status != domain.StatusExpired {
		t.Fatalf("exclusion with insufficient budget = %+v, %v", result, err)
	}
	for index, wantStatus := range []string{"quoted", "expired"} {
		var status string
		if err := database.Raw(`SELECT status FROM operation.operation WHERE id = ?::uuid`,
			items[index].Operation.ID.String()).Scan(&status).Error; err != nil || status != wantStatus {
			t.Fatalf("item %d after budget rollback = %s, %v", index, status, err)
		}
	}
}

func TestConfirmBatchQuoteExpiresAllExcludedItemsWithoutReservation(t *testing.T) {
	database := operationStoreDB(t)
	actor, projectID, batchID, items := seedConfirmableBatch(t, database, 20, 30)
	input := operationapp.ConfirmBatchQuoteInput{ProjectID: projectID, BatchID: batchID,
		RequestID: uuid.NewString(), ExcludeOperationIDs: []uuid.UUID{items[0].Operation.ID, items[1].Operation.ID}}
	result, err := operationStore(database).ConfirmBatchQuote(t.Context(), actor, input)
	if !errors.Is(err, operationapp.ErrQuoteStale) || len(result.Items) != 2 || result.ConfirmedCount != 0 {
		t.Fatalf("empty selected set = %+v, %v", result, err)
	}
	replay, replayErr := operationStore(database).ConfirmBatchQuote(t.Context(), actor, input)
	if !errors.Is(replayErr, operationapp.ErrQuoteStale) || !reflect.DeepEqual(replay, result) {
		t.Fatalf("empty selected set replay = %+v, %v", replay, replayErr)
	}
	var status string
	if err := database.Raw(`SELECT status FROM operation.batch WHERE id = ?::uuid`,
		batchID.String()).Scan(&status).Error; err != nil || status != "expired" {
		t.Fatalf("empty batch status = %s, %v", status, err)
	}
	for _, item := range result.Items {
		if item.Status != domain.StatusExpired || len(item.Reasons) != 1 || item.Reasons[0] != "excluded_by_user" {
			t.Fatalf("excluded result = %+v", item)
		}
	}
}

func TestConfirmBatchQuoteRunsAsRuntimeRole(t *testing.T) {
	database := operationStoreDB(t)
	actor, projectID, batchID, _ := seedConfirmableBatch(t, database, 20)
	err := database.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(`SET LOCAL ROLE glowloom_app`).Error; err != nil {
			return err
		}
		_, err := operationStore(tx).ConfirmBatchQuote(t.Context(), actor,
			operationapp.ConfirmBatchQuoteInput{ProjectID: projectID, BatchID: batchID,
				RequestID: uuid.NewString()})
		return err
	})
	if err != nil {
		t.Fatalf("confirm batch as runtime role: %v", err)
	}
}

func TestConfirmBatchQuoteKeepsFreshSiblingWhenOneQuoteExpires(t *testing.T) {
	database := operationStoreDB(t)
	actor, projectID, batchID, items := seedConfirmableBatch(t, database, 20, 30)
	if err := database.Exec(`UPDATE operation.operation
		SET create_time = now() - interval '2 hours',
		    quote_expires_at = now() - interval '1 hour'
		WHERE id = ?::uuid`, items[1].Operation.ID.String()).Error; err != nil {
		t.Fatal(err)
	}
	result, err := operationStore(database).ConfirmBatchQuote(t.Context(), actor,
		operationapp.ConfirmBatchQuoteInput{ProjectID: projectID, BatchID: batchID,
			RequestID: uuid.NewString()})
	if err != nil || result.ConfirmedCount != 1 || result.QuoteTotalMicros != 20 || len(result.Items) != 2 {
		t.Fatalf("partly stale batch = %+v, %v", result, err)
	}
	var expired struct {
		Status      string
		FailureCode *string
	}
	if err := database.Raw(`SELECT status, failure_code FROM operation.operation WHERE id = ?::uuid`,
		items[1].Operation.ID.String()).Scan(&expired).Error; err != nil ||
		expired.Status != "expired" || expired.FailureCode == nil || *expired.FailureCode != "quote_expired" {
		t.Fatalf("expired batch item = %+v, %v", expired, err)
	}
}

func TestConfirmBatchQuoteIncludesPreviouslyExpiredSibling(t *testing.T) {
	database := operationStoreDB(t)
	actor, projectID, batchID, items := seedConfirmableBatch(t, database, 20, 30)
	if err := database.Exec(`UPDATE operation.operation
		SET status = 'expired', failure_code = 'quote_expired'
		WHERE id = ?::uuid`, items[1].Operation.ID.String()).Error; err != nil {
		t.Fatal(err)
	}
	result, err := operationStore(database).ConfirmBatchQuote(t.Context(), actor,
		operationapp.ConfirmBatchQuoteInput{ProjectID: projectID, BatchID: batchID,
			RequestID: uuid.NewString()})
	if err != nil || result.ConfirmedCount != 1 || len(result.Items) != 2 {
		t.Fatalf("previously expired sibling = %+v, %v", result, err)
	}
}

func TestConfirmBatchQuoteWaitsForBillingAdmissionBeforeLockingReuseSource(t *testing.T) {
	database := operationStoreDB(t)
	actor, projectID, batchID, items := seedConfirmableBatch(t, database, 0)
	hash := uuid.NewString()
	sourceID := seedCompletedOutput(t, database, projectID, hash, "passed", "ready", "passed")
	canvas := domain.CanvasSource{CanvasID: uuid.New(), NodeID: uuid.New(), Revision: 1}
	encoded, err := json.Marshal(canvas)
	require.NoError(t, err)
	require.NoError(t, database.Exec(`UPDATE operation.operation SET input_hash=?,reused_from_id=?,source_context=?::jsonb WHERE id=?`,
		hash, sourceID, string(encoded), items[0].Operation.ID).Error)

	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	admission := database.WithContext(ctx).Begin()
	require.NoError(t, admission.Error)
	defer admission.Rollback()
	require.NoError(t, admission.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?,0))`, "billing-admission/"+projectID.String()).Error)
	var admissionPID int
	require.NoError(t, admission.Raw("SELECT pg_backend_pid()").Row().Scan(&admissionPID))
	pids := make(chan int, 1)
	done := make(chan struct{})
	var result operationapp.ConfirmBatchQuoteResult
	var confirmErr error
	go func() {
		defer close(done)
		confirmErr = database.WithContext(ctx).Connection(func(conn *gorm.DB) error {
			var pid int
			if err := conn.Raw("SELECT pg_backend_pid()").Row().Scan(&pid); err != nil {
				return err
			}
			pids <- pid
			var err error
			result, err = operationStore(conn).ConfirmBatchQuote(ctx, actor, operationapp.ConfirmBatchQuoteInput{
				ProjectID: projectID, BatchID: batchID, RequestID: uuid.NewString(),
			})
			return err
		})
	}()
	t.Cleanup(func() {
		cancel()
		<-done
	})
	var confirmPID int
	select {
	case confirmPID = <-pids:
	case <-done:
		t.Fatalf("confirm batch exited before opening a connection: %v", confirmErr)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	require.Eventually(t, func() bool {
		var blocked bool
		err := database.WithContext(ctx).Raw("SELECT ? = ANY(pg_blocking_pids(?))", admissionPID, confirmPID).Row().Scan(&blocked)
		return err == nil && blocked
	}, 5*time.Second, 10*time.Millisecond, "batch confirmation never waited for project admission")
	// Creating a reuse quote while holding admission takes exactly this row
	// lock through its foreign key to the previously completed operation.
	var locked uuid.UUID
	require.NoError(t, admission.Raw("SELECT id FROM operation.operation WHERE id=? FOR KEY SHARE NOWAIT", sourceID).Row().Scan(&locked))
	require.Equal(t, sourceID, locked)
	require.NoError(t, admission.Commit().Error)
	<-done
	require.NoError(t, confirmErr)
	require.EqualValues(t, 1, result.ConfirmedCount)
}

func TestConfirmBatchQuoteHandlesSharedReuseSourcesInReverseOrder(t *testing.T) {
	database := operationStoreDB(t)
	actor, projectID, firstBatch, firstItems := seedConfirmableBatch(t, database, 0, 0)
	secondBatch, secondItems := seedProjectBatch(t, database, actor, projectID, 0, 0)
	firstHash, secondHash := uuid.NewString(), uuid.NewString()
	firstSource := seedCompletedOutput(t, database, projectID, firstHash, "passed", "ready", "passed")
	secondSource := seedCompletedOutput(t, database, projectID, secondHash, "passed", "ready", "passed")
	for index, items := range [][]pgoperation.QuoteItem{firstItems, secondItems} {
		first, second := items[0].Operation.ID, items[1].Operation.ID
		if first.String() > second.String() {
			first, second = second, first
		}
		if index == 1 {
			first, second = second, first
		}
		require.NoError(t, database.Exec(`UPDATE operation.operation SET input_hash=?,reused_from_id=? WHERE id=?`, firstHash, firstSource, first).Error)
		require.NoError(t, database.Exec(`UPDATE operation.operation SET input_hash=?,reused_from_id=? WHERE id=?`, secondHash, secondSource, second).Error)
	}

	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	start := make(chan struct{})
	type confirmation struct {
		result operationapp.ConfirmBatchQuoteResult
		err    error
	}
	done := make(chan confirmation, 2)
	for _, batch := range []uuid.UUID{firstBatch, secondBatch} {
		go func() {
			<-start
			result, err := operationStore(database).ConfirmBatchQuote(ctx, actor, operationapp.ConfirmBatchQuoteInput{
				ProjectID: projectID, BatchID: batch, RequestID: uuid.NewString(),
			})
			done <- confirmation{result, err}
		}()
	}
	close(start)
	for _, confirmed := range []confirmation{<-done, <-done} {
		require.NoError(t, confirmed.err)
		require.EqualValues(t, 2, confirmed.result.ConfirmedCount)
	}
}

func TestConfirmBatchQuoteRejectsRunningBatchWithoutWaitingForBillingAdmission(t *testing.T) {
	database := operationStoreDB(t)
	actor, projectID, batchID, _ := seedConfirmableBatch(t, database, 20)
	request := operationapp.ConfirmBatchQuoteInput{ProjectID: projectID, BatchID: batchID, RequestID: uuid.NewString()}
	store := operationStore(database)
	_, err := store.ConfirmBatchQuote(t.Context(), actor, request)
	require.NoError(t, err)
	require.NoError(t, database.Exec(`UPDATE operation.batch SET status='running' WHERE id=?`, batchID).Error)

	admission := database.WithContext(t.Context()).Begin()
	require.NoError(t, admission.Error)
	defer admission.Rollback()
	require.NoError(t, admission.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?,0))`, "billing-admission/"+projectID.String()).Error)

	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	request.RequestID = uuid.NewString()
	_, err = store.ConfirmBatchQuote(ctx, actor, request)
	require.ErrorIs(t, err, domain.ErrQuoteNotConfirmable)
}

func seedConfirmableBatch(t *testing.T, database *gorm.DB, amounts ...int64) (identityapp.Principal, uuid.UUID, uuid.UUID, []pgoperation.QuoteItem) {
	t.Helper()
	actor, projectID := operationStoreProject(t, database)
	batchID, items := seedProjectBatch(t, database, actor, projectID, amounts...)
	return actor, projectID, batchID, items
}

func seedProjectBatch(t *testing.T, database *gorm.DB, actor identityapp.Principal, projectID uuid.UUID, amounts ...int64) (uuid.UUID, []pgoperation.QuoteItem) {
	t.Helper()
	quoted, _, _ := seedQuoteCatalog(t, database, projectID, time.Now().UTC())
	batchID := uuid.New()
	items := make([]pgoperation.QuoteItem, 0, len(amounts))
	var total int64
	for _, amount := range amounts {
		item := quotedSnapshotItem(projectID, amount)
		item.Operation.Capability = quoted.Capability
		item.Operation.ModelProfileVersionID = quoted.ModelProfileVersionID
		item.Operation.PriceRuleVersionID = quoted.PriceRuleVersionID
		item.Operation.BatchID = &batchID
		items = append(items, item)
		total += amount
	}
	batch := domain.Batch{ID: batchID, ProjectID: projectID, Kind: "mixed",
		Scope: json.RawMessage(`{}`), Status: domain.BatchStatusQuoted,
		TotalCount: int32(len(items)), QuoteTotalMicros: total}
	if err := operationStore(database).CreateQuoteSnapshot(t.Context(), actor, &batch, items); err != nil {
		t.Fatal(err)
	}
	return batchID, items
}
