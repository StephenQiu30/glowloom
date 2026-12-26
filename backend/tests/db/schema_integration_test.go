package db_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"go.opentelemetry.io/otel/trace/noop"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	"github.com/StephenQiu30/glowloom-server/backend/tests/schemafixture"
)

// The supplied database must be empty. Every probe rolls back its own changes.
func TestSchemaInitializesEmptyDatabaseAndRejectsReplay(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_SCHEMA_DB_DSN")
	if dsn == "" {
		t.Skip("set GLOWLOOM_TEST_SCHEMA_DB_DSN to an empty disposable PostgreSQL database")
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	conn, err := db.Open(ctx, dsn, noop.NewTracerProvider())
	if err != nil {
		t.Fatalf("open schema test database: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	pool, err := conn.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	schema, err := schemafixture.Read(filepath.Join("..", "..", "db", "schema.sql"))
	if err != nil {
		t.Fatal(err)
	}
	tx, err := pool.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, string(schema)); err != nil {
		t.Fatalf("initialize empty database from schema.sql: %v", err)
	}
	var duplicates string
	if err := tx.QueryRowContext(ctx, `
		SELECT coalesce(string_agg(names, ', '), '') FROM (
			SELECT string_agg(i.indexrelid::regclass::text, ', ' ORDER BY i.indexrelid) AS names
			FROM pg_index i
			JOIN pg_class c ON c.oid = i.indexrelid
			JOIN pg_namespace n ON n.oid = c.relnamespace
			WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
			  AND NOT i.indisunique AND NOT i.indisexclusion
			GROUP BY i.indrelid, c.relam, c.reloptions, c.reltablespace, i.indnkeyatts,
			         i.indkey, i.indclass, i.indcollation, i.indoption, i.indpred::text, i.indexprs::text
			HAVING count(*) > 1
		) redundant`).Scan(&duplicates); err != nil {
		t.Fatal(err)
	}
	if duplicates != "" {
		t.Errorf("duplicate indexes in initial schema: %s", duplicates)
	}
	for _, parent := range []string{"audit.audit_log", "infra.outbox", "operation.provider_call"} {
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM pg_inherits WHERE inhparent = $1::regclass`, parent).Scan(&count); err != nil || count != 5 {
			t.Fatalf("%s partitions = %d, error = %v; want current and three future UTC months plus default", parent, count, err)
		}
	}
	var canAppend, canRead, canUpdate, canDelete, canTruncate bool
	if err := tx.QueryRowContext(ctx, `SELECT
		has_table_privilege('glowloom_app', 'audit.audit_log', 'INSERT'),
		has_table_privilege('glowloom_app', 'audit.audit_log', 'SELECT'),
		has_table_privilege('glowloom_app', 'audit.audit_log', 'UPDATE'),
		has_table_privilege('glowloom_app', 'audit.audit_log', 'DELETE'),
		has_table_privilege('glowloom_app', 'audit.audit_log', 'TRUNCATE')
	`).Scan(&canAppend, &canRead, &canUpdate, &canDelete, &canTruncate); err != nil {
		t.Fatal(err)
	}
	if !canAppend || !canRead || canUpdate || canDelete || canTruncate {
		t.Fatalf("audit privileges insert/select/update/delete/truncate = %t/%t/%t/%t/%t", canAppend, canRead, canUpdate, canDelete, canTruncate)
	}
	for _, table := range []string{"identity.user_session", "identity.login_guard", "identity.auth_event", "canvas.node_input", "canvas.save_receipt"} {
		if err := tx.QueryRowContext(ctx, `SELECT
			has_table_privilege('glowloom_app', $1, 'INSERT'),
			has_table_privilege('glowloom_app', $1, 'SELECT'),
			has_table_privilege('glowloom_app', $1, 'UPDATE'),
			has_table_privilege('glowloom_app', $1, 'DELETE'),
			has_table_privilege('glowloom_app', $1, 'TRUNCATE')`, table).Scan(&canAppend, &canRead, &canUpdate, &canDelete, &canTruncate); err != nil {
			t.Fatal(err)
		}
		wantUpdate := table == "identity.user_session" || table == "identity.login_guard"
		if !canAppend || !canRead || canUpdate != wantUpdate || canDelete || canTruncate {
			t.Fatalf("%s privileges insert/select/update/delete/truncate = %t/%t/%t/%t/%t", table, canAppend, canRead, canUpdate, canDelete, canTruncate)
		}
	}
	for _, name := range []string{"workspace.evidence_semantic_policy", "workspace.agent_evidence_vector_manifest", "agent.knowledge_ingestion_audits"} {
		var absent bool
		if err := tx.QueryRowContext(ctx, "SELECT to_regclass($1) IS NULL", name).Scan(&absent); err != nil || !absent {
			t.Fatalf("retired table %s: absent=%v err=%v", name, absent, err)
		}
	}
	if _, err := tx.ExecContext(ctx, "SAVEPOINT schema_replay"); err != nil {
		t.Fatal(err)
	}
	_, replayErr := tx.ExecContext(ctx, string(schema))
	if replayErr == nil || !strings.Contains(replayErr.Error(), "requires an empty business database") {
		t.Fatalf("schema replay error = %v; want explicit nonempty database rejection", replayErr)
	}
	if _, err := tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT schema_replay"); err != nil {
		t.Fatal(err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	var remains bool
	if err := pool.QueryRowContext(ctx, "SELECT to_regnamespace('audit') IS NOT NULL").Scan(&remains); err != nil || remains {
		t.Fatalf("rollback left schema objects = %t, error = %v", remains, err)
	}
}
