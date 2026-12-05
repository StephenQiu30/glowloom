package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"os"
	"time"

	"github.com/google/uuid"
	"go.opentelemetry.io/otel/trace/noop"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	ep "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func runRAG(args []string) error {
	usage := errors.New("usage: glowloom rag status|disable --project UUID | enable --project UUID --actor UUID --credits N | rebuild --project UUID --actor UUID | shadow --project UUID --actor UUID | eval --project UUID --actor UUID --trial UUID --cases FILE")
	if len(args) == 0 {
		return usage
	}
	f := flag.NewFlagSet("rag", flag.ContinueOnError)
	var project, actor uuid.UUID
	f.TextVar(&project, "project", uuid.Nil, "project UUID")
	var credits int64
	var trial uuid.UUID
	var casesFile string
	switch args[0] {
	case "enable":
		f.TextVar(&actor, "actor", uuid.Nil, "authorized indexing actor")
		f.Int64Var(&credits, "credits", 0, "cumulative embedding credit allowance")
	case "rebuild", "shadow":
		f.TextVar(&actor, "actor", uuid.Nil, "current indexing actor")
	case "eval":
		f.TextVar(&actor, "actor", uuid.Nil, "authorized project indexing actor")
		f.TextVar(&trial, "trial", uuid.Nil, "unique evaluation trial")
		f.StringVar(&casesFile, "cases", "", "labelled JSON cases")
	case "disable", "status":
	default:
		return usage
	}
	if err := f.Parse(args[1:]); err != nil {
		return err
	}
	if f.NArg() != 0 || project == uuid.Nil || args[0] == "enable" && (actor == uuid.Nil || credits <= 0) {
		return usage
	}
	timeout := 30 * time.Second
	if args[0] == "eval" {
		if actor == uuid.Nil || trial == uuid.Nil || casesFile == "" {
			return usage
		}
		timeout = 30 * time.Minute
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	conn, err := platformdb.Open(ctx, os.Getenv("GLOWLOOM_RAG_OPERATOR_DB_DSN"), noop.NewTracerProvider())
	if err != nil {
		return errors.New("open explicit GLOWLOOM_RAG_OPERATOR_DB_DSN failed")
	}
	defer func() { _ = conn.Close() }()
	if args[0] == "eval" {
		return runRAGEval(ctx, conn.DB, project, actor, trial, casesFile)
	}
	if args[0] == "shadow" {
		if actor == uuid.Nil {
			return usage
		}
		return aigateway.ScheduleEvidenceShadow(ctx, conn.DB, project, actor)
	}
	if args[0] == "rebuild" {
		return aigateway.RebuildEvidence(ctx, conn.DB, project, actor)
	}
	if args[0] != "status" {
		return aigateway.ConfigureEvidence(ctx, conn.DB, project, actor, credits, args[0] == "enable")
	}
	out, err := ep.ReadPolicyStatus(conn.DB.WithContext(ctx), project)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(out)
}

func runRAGEval(ctx context.Context, db *gorm.DB, project, actor, trial uuid.UUID, path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	const maxBytes = 1 << 20
	raw, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return err
	}
	if len(raw) > maxBytes {
		return errors.New("evaluation manifest exceeds 1 MiB")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var cases []aigateway.EvidenceCase
	if err := decoder.Decode(&cases); err != nil {
		return err
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return errors.New("invalid trailing evaluation data")
	}
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	runtime, err := aigateway.New(db, cfg)
	if err != nil {
		return err
	}
	out, trialErr := runtime.EvaluateEvidence(ctx, project, actor, trial, cases)
	if err := json.NewEncoder(os.Stdout).Encode(out); err != nil {
		return err
	}
	return trialErr
}
