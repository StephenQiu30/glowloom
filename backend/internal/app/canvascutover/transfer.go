package canvascutover

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type tableDigest struct {
	Table  string `json:"table"`
	Rows   int64  `json:"rows"`
	SHA256 string `json:"sha256"`
}

type cutoverReport struct {
	Committed bool          `json:"committed"`
	Tables    []tableDigest `json:"tables"`
}

// Tables follow the target foreign keys so triggers and constraints stay on.
var canvasTables = []string{
	"document", "node", "node_input", "edge", "command_log", "save_receipt",
	"collab_checkpoint", "collab_document", "collab_update", "collab_field_version",
	"collab_receipt", "collab_version", "collab_control_receipt",
	"asset_preference", "asset_creation_receipt", "assistant_session", "director_recovery",
	"project_copy_snapshot", "project_copy_receipt",
}

const copySessionSettings = `
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog;
SET LOCAL timezone = 'UTC';
SET LOCAL datestyle = 'ISO, YMD';
SET LOCAL intervalstyle = 'iso_8601';
SET LOCAL extra_float_digits = 3;
SET LOCAL bytea_output = 'hex';
`

func transfer(ctx context.Context, source, target *pgx.Conn, commit bool) (report cutoverReport, err error) {
	if err := checkDatabases(ctx, source, target); err != nil {
		return report, err
	}
	src, err := source.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead})
	if err != nil {
		return report, err
	}
	rollback := func(name string, tx pgx.Tx) {
		rollbackCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if rollbackErr := tx.Rollback(rollbackCtx); rollbackErr != nil && !errors.Is(rollbackErr, pgx.ErrTxClosed) {
			err = errors.Join(err, fmt.Errorf("roll back %s transaction: %w", name, rollbackErr))
		}
	}
	defer rollback("source", src)
	dst, err := target.Begin(ctx)
	if err != nil {
		return report, err
	}
	defer rollback("destination", dst)
	for _, tx := range []pgx.Tx{src, dst} {
		if _, err := tx.Exec(ctx, copySessionSettings); err != nil {
			return report, err
		}
	}
	shared := qualifiedTables(canvasTables)
	sourceTables := shared + ", workspace.project, workspace.project_copy_job, media.purge_job, media.purge_item, media.media_asset, agent_business.call_receipt, agent_business.run_authorization, infra.outbox, infra.idempotency_record"
	if _, err := src.Exec(ctx, "LOCK TABLE "+sourceTables+" IN SHARE MODE"); err != nil {
		return report, fmt.Errorf("freeze source tables: %w", err)
	}
	exclusive := []string{"project_registration", "authority_watermark", "authority_invalidation", "asset_purge_fence", "mcp_call_receipt"}
	targetTables := append(slices.Clone(canvasTables), exclusive...)
	if _, err := dst.Exec(ctx, "LOCK TABLE "+qualifiedTables(targetTables)+", infra.outbox, infra.idempotency_record IN ACCESS EXCLUSIVE MODE"); err != nil {
		return report, fmt.Errorf("lock empty destination: %w", err)
	}
	if err := checkTableSet(ctx, src, canvasTables); err != nil {
		return report, fmt.Errorf("check backend tables: %w", err)
	}
	if err := checkTableSet(ctx, dst, targetTables); err != nil {
		return report, fmt.Errorf("check canvas tables: %w", err)
	}
	for _, table := range append(strings.Split(qualifiedTables(targetTables), ", "), "infra.outbox", "infra.idempotency_record") {
		if err := requireAbsent(ctx, dst, "SELECT 1 FROM "+table, "destination already contains data in "+table); err != nil {
			return report, err
		}
	}
	if err := checkSourceReady(ctx, src); err != nil {
		return report, err
	}
	if err := transferTable(ctx, src, dst, &report, "canvas", "project_registration", projectRegistrations); err != nil {
		return report, err
	}
	for _, table := range canvasTables {
		if err := transferTable(ctx, src, dst, &report, "canvas", table, ""); err != nil {
			return report, err
		}
	}
	if err := transferTable(ctx, src, dst, &report, "canvas", "asset_purge_fence", purgedAssets); err != nil {
		return report, err
	}
	if err := transferTable(ctx, src, dst, &report, "canvas", "mcp_call_receipt", canvasReceipts); err != nil {
		return report, err
	}
	if err := transferTable(ctx, src, dst, &report, "infra", "idempotency_record", documentReceipts); err != nil {
		return report, err
	}
	if _, err := dst.Exec(ctx, "SET CONSTRAINTS ALL IMMEDIATE"); err != nil {
		return report, fmt.Errorf("check imported Canvas relationships: %w", err)
	}
	if err := requireAbsent(ctx, dst, `SELECT 1 FROM canvas.document d LEFT JOIN canvas.project_registration p ON p.project_id=d.project_id
LEFT JOIN canvas.document m ON m.id=p.canvas_id AND m.project_id=p.project_id
WHERE p.project_id IS NULL OR m.id IS NULL`, "imported document has no registered project or primary canvas"); err != nil {
		return report, err
	}
	if commit {
		// A sequence change may survive transaction rollback. It is performed
		// only after verification and only against the empty, locked destination.
		var revision int64
		var called bool
		if err := src.QueryRow(ctx, "SELECT last_value,is_called FROM canvas.director_recovery_revision").Scan(&revision, &called); err != nil {
			return report, err
		}
		if _, err := dst.Exec(ctx, "SELECT setval('canvas.director_recovery_revision', $1, $2)", revision, called); err != nil {
			return report, err
		}
		if err := dst.Commit(ctx); err != nil {
			return report, fmt.Errorf("commit Canvas import: %w", err)
		}
		report.Committed = true
	}
	return report, nil
}

func checkDatabases(ctx context.Context, src, dst *pgx.Conn) error {
	var validSource, validTarget bool
	if err := src.QueryRow(ctx, `SELECT to_regclass('workspace.project') IS NOT NULL
AND to_regclass('canvas.document') IS NOT NULL AND to_regclass('canvas.project_registration') IS NULL`).Scan(&validSource); err != nil {
		return err
	}
	if err := dst.QueryRow(ctx, `SELECT to_regclass('canvas.project_registration') IS NOT NULL
AND NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname IN ('workspace','identity','media','agent_business'))`).Scan(&validTarget); err != nil {
		return err
	}
	if !validSource || !validTarget {
		return fmt.Errorf("source must be a Backend database and target must use the independent Canvas schema")
	}
	return nil
}

func qualifiedTables(tables []string) string {
	qualified := make([]string, 0, len(tables))
	for _, table := range tables {
		qualified = append(qualified, pgx.Identifier{"canvas", table}.Sanitize())
	}
	return strings.Join(qualified, ", ")
}

func checkTableSet(ctx context.Context, tx pgx.Tx, expected []string) error {
	var actual []string
	err := tx.QueryRow(ctx, `SELECT array_agg(c.relname::text ORDER BY c.relname::text COLLATE "C")
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='canvas' AND c.relkind='r'`).Scan(&actual)
	if err != nil {
		return err
	}
	expected = slices.Clone(expected)
	slices.Sort(expected)
	if !slices.Equal(actual, expected) {
		return fmt.Errorf("unexpected Canvas table set %v", actual)
	}
	return nil
}

func requireAbsent(ctx context.Context, tx pgx.Tx, query, reason string) error {
	var present bool
	err := tx.QueryRow(ctx, "SELECT EXISTS("+query+")").Scan(&present)
	if err == nil && present {
		return errors.New(reason)
	}
	return err
}

func transferTable(ctx context.Context, src, dst pgx.Tx, report *cutoverReport, schema, name, query string) error {
	qualified := pgx.Identifier{schema, name}.Sanitize()
	columns, order, err := copyColumns(ctx, dst, qualified)
	if err != nil {
		return err
	}
	if query == "" {
		sourceColumns, _, err := copyColumns(ctx, src, qualified)
		if err != nil {
			return err
		}
		if !slices.Equal(sourceColumns, columns) {
			return fmt.Errorf("different source and destination columns for %s", qualified)
		}
		query = "SELECT " + strings.Join(columns, ", ") + " FROM " + qualified
	}
	columnList := strings.Join(columns, ", ")
	selectRows := "SELECT " + columnList + " FROM (" + query + ") AS data ORDER BY " + order
	targetRows := "SELECT " + columnList + " FROM " + qualified + " ORDER BY " + order
	hashSource := sha256.New()
	hashTarget := sha256.New()
	reader, writer := io.Pipe()
	type export struct {
		rows int64
		err  error
	}
	finished := make(chan export, 1)
	go func() {
		tag, err := src.Conn().PgConn().CopyTo(ctx, io.MultiWriter(hashSource, writer), "COPY ("+selectRows+") TO STDOUT")
		_ = writer.CloseWithError(err)
		finished <- export{rows: tag.RowsAffected(), err: err}
	}()
	importTag, copyErr := dst.Conn().PgConn().CopyFrom(ctx, reader, "COPY "+qualified+" ("+columnList+") FROM STDIN")
	_ = reader.CloseWithError(copyErr)
	produced := <-finished
	if err := errors.Join(copyErr, produced.err); err != nil {
		return fmt.Errorf("copy %s: %w", qualified, err)
	}
	verified, err := dst.Conn().PgConn().CopyTo(ctx, hashTarget, "COPY ("+targetRows+") TO STDOUT")
	if err != nil {
		return fmt.Errorf("verify %s: %w", qualified, err)
	}
	if produced.rows != importTag.RowsAffected() || produced.rows != verified.RowsAffected() || !slices.Equal(hashSource.Sum(nil), hashTarget.Sum(nil)) {
		return fmt.Errorf("copy verification mismatch on %s", qualified)
	}
	report.Tables = append(report.Tables, tableDigest{Table: schema + "." + name, Rows: verified.RowsAffected(), SHA256: hex.EncodeToString(hashTarget.Sum(nil))})
	return nil
}

func copyColumns(ctx context.Context, tx pgx.Tx, table string) ([]string, string, error) {
	var columns, key []string
	err := tx.QueryRow(ctx, `SELECT array_agg(quote_ident(a.attname) ORDER BY a.attname),
 ARRAY(SELECT quote_ident(p.attname)
 FROM pg_index i CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum,ordinality)
 JOIN pg_attribute p ON p.attrelid=i.indrelid AND p.attnum=k.attnum
 WHERE i.indrelid=$1::regclass AND i.indisprimary ORDER BY k.ordinality)
FROM pg_attribute a WHERE a.attrelid=$1::regclass AND a.attnum>0 AND NOT a.attisdropped`, table).Scan(&columns, &key)
	if err != nil {
		return nil, "", err
	}
	if len(columns) == 0 || len(key) == 0 {
		return nil, "", fmt.Errorf("missing columns or a primary key for %s", table)
	}
	return columns, strings.Join(key, ", "), nil
}
