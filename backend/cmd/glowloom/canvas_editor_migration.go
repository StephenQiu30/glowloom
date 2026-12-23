package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"strings"

	"go.opentelemetry.io/otel/trace/noop"

	canvasstore "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/yjsruntime"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func migrateCanvasEditor(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("canvas-migrate-editor", flag.ContinueOnError)
	apply := flags.Bool("commit", false, "persist the migration after a verified backup and stopped writes")
	if err := flags.Parse(args); err != nil {
		return err
	}
	dsn := os.Getenv("GLOWLOOM_CANVAS_DB_DSN")
	endpoint := os.Getenv("GLOWLOOM_CANVAS_RUNTIME_URL")
	token := os.Getenv("GLOWLOOM_COLLAB_RUNTIME_TOKEN")
	if flags.NArg() != 0 || strings.TrimSpace(dsn) == "" || !strings.HasPrefix(endpoint, "grpc://") || len(token) < 32 {
		return fmt.Errorf("set GLOWLOOM_CANVAS_DB_DSN, GLOWLOOM_CANVAS_RUNTIME_URL and GLOWLOOM_COLLAB_RUNTIME_TOKEN")
	}
	connection, err := db.Open(ctx, dsn, noop.NewTracerProvider())
	if err != nil {
		return err
	}
	defer func() { _ = connection.Close() }()
	runtime := yjsruntime.New(endpoint, token)
	defer func() { _ = runtime.Close() }()
	counts, err := canvasstore.MigrateEditorData(ctx, connection.DB, runtime, *apply)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(struct {
		Committed bool
		canvasstore.EditorMigrationCounts
	}{*apply, counts})
}
