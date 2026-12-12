// Package operationoperator runs read-only reconciliation of historical operations.
package operationoperator

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/google/uuid"
	"go.opentelemetry.io/otel/trace/noop"
	"gorm.io/gorm"

	billingpg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/adapter/postgres"
	catalogpg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/postgres"
	operationpg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/postgres"
	mediapg "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

const maxOperations = 100

// Run reports historical supplier evidence and ledger consistency without sending
// a provider request, modifying a receipt or posting a ledger entry.
func Run(args []string) error {
	const dsnEnv = "GLOWLOOM_OPERATION_OPERATOR_DB_DSN"
	flags := flag.NewFlagSet("operation-reconcile", flag.ContinueOnError)
	var ids []uuid.UUID
	selected := map[uuid.UUID]bool{}
	flags.Func("operation", "historical Operation UUID (repeatable)", func(value string) error {
		id, err := uuid.Parse(value)
		if err != nil || id == uuid.Nil || selected[id] || len(ids) >= maxOperations {
			return errors.New("provide up to 100 distinct non-zero Operation UUIDs")
		}
		selected[id] = true
		ids = append(ids, id)
		return nil
	})
	evidenceFile := flags.String("evidence", "", "optional reviewed original-account reconciliation JSON")
	tlsFile := flags.String("tls-export", "", "optional normalized original-account TLS export")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if len(ids) == 0 || flags.NArg() > 0 {
		return errors.New("usage: glowloom operation-reconcile --operation UUID [--operation UUID] [--evidence FILE] [--tls-export FILE]")
	}
	evidence, err := readEvidence(*evidenceFile, selected)
	if err != nil {
		return err
	}
	export, err := readTLSExport(*tlsFile)
	if err != nil {
		return err
	}
	dsn := os.Getenv(dsnEnv)
	if dsn == "" {
		return fmt.Errorf("set the explicit operator connection in %s", dsnEnv)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	conn, err := platformdb.Open(ctx, dsn, noop.NewTracerProvider())
	if err != nil {
		return fmt.Errorf("open explicit %s failed", dsnEnv)
	}
	defer func() { _ = conn.Close() }()
	rows, err := readSnapshot(ctx, conn.DB, ids)
	if err != nil {
		return err
	}
	if err := reconcile(rows, evidence); err != nil {
		return err
	}
	if err := addTLSCandidates(rows, export); err != nil {
		return err
	}
	encoder := json.NewEncoder(os.Stdout)
	encoder.SetIndent("", "  ")
	return encoder.Encode(rows)
}

func readSnapshot(ctx context.Context, db *gorm.DB, ids []uuid.UUID) ([]report, error) {
	rows := make([]report, 0, len(ids))
	err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for _, id := range ids {
			row, err := readOperation(tx, id)
			if err != nil {
				return fmt.Errorf("audit Operation %s: %w", id, err)
			}
			rows = append(rows, row)
		}
		return nil
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	return rows, err
}

func readOperation(tx *gorm.DB, id uuid.UUID) (report, error) {
	row := report{OperationID: id}
	local, err := operationpg.ReadLegacyOperationEvidence(tx, id)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		row.Status = "not_found"
		return row, nil
	}
	if err != nil {
		return row, err
	}
	op := local.Operation
	row.Status, row.FailureCode = op.Status, op.FailureCode
	row.ProjectID, row.CredentialID, row.RequestKey = op.ProjectID, local.CredentialID, op.ProviderRequestKey
	row.ReservationID, row.SettledMicros = op.ReservationID, op.SettledMicros
	row.Calls = local.Calls
	row.HasResult, row.HasOutput, row.HasArtifactDelivery = local.HasResult, local.HasOutput, local.HasArtifactDelivery
	row.HasManualDecision = local.HasManualDecision
	row.ProviderModel, err = catalogpg.ReadLegacyProviderModel(tx, op.ModelProfileVersionID)
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return row, err
	}
	row.HasMediaReceipt, err = mediapg.HasLegacyOperationReceipts(tx, id)
	if err != nil {
		return row, err
	}
	row.Reservations, err = billingpg.ReadLegacyReservations(tx, id, row.ReservationID)
	return row, err
}
