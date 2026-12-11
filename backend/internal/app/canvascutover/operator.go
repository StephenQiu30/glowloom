// Package canvascutover copies a stopped monolith's Canvas data into a
// separately initialized Canvas database. It never runs in the service roles.
package canvascutover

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

	"github.com/jackc/pgx/v5"
)

// Run executes the explicit offline Canvas cutover operation.
func Run(args []string) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	flags := flag.NewFlagSet("canvas-cutover", flag.ContinueOnError)
	commit := flags.Bool("commit", false, "commit the verified import to the empty Canvas database")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return fmt.Errorf("unexpected canvas-cutover argument")
	}
	return run(ctx, *commit)
}

func run(ctx context.Context, commit bool) (err error) {
	sourceDSN := os.Getenv("GLOWLOOM_CANVAS_CUTOVER_SOURCE_DSN")
	targetDSN := os.Getenv("GLOWLOOM_CANVAS_CUTOVER_TARGET_DSN")
	if sourceDSN == "" || targetDSN == "" {
		return fmt.Errorf("set GLOWLOOM_CANVAS_CUTOVER_SOURCE_DSN and GLOWLOOM_CANVAS_CUTOVER_TARGET_DSN")
	}
	source, err := pgx.Connect(ctx, sourceDSN)
	if err != nil {
		return fmt.Errorf("connect Backend snapshot: %w", err)
	}
	closeConnection := func(name string, conn *pgx.Conn) {
		closeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if closeErr := conn.Close(closeCtx); closeErr != nil {
			err = errors.Join(err, fmt.Errorf("close %s connection: %w", name, closeErr))
		}
	}
	defer closeConnection("source", source)
	target, err := pgx.Connect(ctx, targetDSN)
	if err != nil {
		return fmt.Errorf("connect Canvas destination: %w", err)
	}
	defer closeConnection("destination", target)
	report, err := transfer(ctx, source, target, commit)
	if err != nil {
		return err
	}
	// The report contains counts and digests only.
	return json.NewEncoder(os.Stdout).Encode(report)
}
