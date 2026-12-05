// Package evidenceoperator exposes offline administration of Go-owned evidence policy.
package evidenceoperator

import (
	"context"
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

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// Run executes an explicit policy operation. It does not start services or invoke Milvus or a supplier.
func Run(args []string) error {
	const dsnEnv = "GLOWLOOM_EVIDENCE_OPERATOR_DB_DSN"
	usage := errors.New("usage: glowloom project-evidence-policy status|disable --project UUID | enable --project UUID --actor UUID --credits N | rebuild|resume|rollback --project UUID --actor UUID")
	if len(args) == 0 {
		return usage
	}
	command := args[0]
	flags := flag.NewFlagSet(command, flag.ContinueOnError)
	var project, actor uuid.UUID
	var credits int64
	flags.TextVar(&project, "project", uuid.Nil, "project UUID")
	switch command {
	case "enable":
		flags.Int64Var(&credits, "credits", 0, "cumulative embedding allowance")
		fallthrough
	case "rebuild", "resume", "rollback":
		flags.TextVar(&actor, "actor", uuid.Nil, "authorized index actor UUID")
	case "status", "disable":
	default:
		return usage
	}
	if err := flags.Parse(args[1:]); err != nil {
		return err
	}
	needsActor := command != "status" && command != "disable"
	if flags.NArg() != 0 || project == uuid.Nil || (needsActor && actor == uuid.Nil) || (command == "enable" && credits <= 0) {
		return usage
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
	switch command {
	case "status":
		status, err := evidencepg.ReadPolicyStatus(conn.DB.WithContext(ctx), project)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(status)
	case "rebuild":
		return aigateway.RebuildEvidence(ctx, conn.DB, project, actor)
	case "resume":
		return aigateway.ResumeEvidenceIndex(ctx, conn.DB, project, actor)
	case "rollback":
		return aigateway.RollbackEvidenceToLexical(ctx, conn.DB, project, actor)
	default:
		return aigateway.ConfigureEvidence(ctx, conn.DB, project, actor, credits, command == "enable")
	}
}
