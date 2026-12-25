package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"os"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog/official"
)

func syncCatalog(args []string) error {
	flags := flag.NewFlagSet("catalog-sync", flag.ContinueOnError)
	apply := flags.Bool("apply", false, "append reference prices for review")
	interval := flags.Duration("interval", 0, "repeat after this duration (zero runs once)")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("unexpected catalog-sync argument")
	}
	dsn := os.Getenv("GLOWLOOM_CATALOG_DSN")
	if dsn == "" || (*interval != 0 && *interval < time.Hour) {
		return errors.New("set GLOWLOOM_CATALOG_DSN and use interval 0 or >=1h")
	}
	for {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		db, err := pgx.Connect(ctx, dsn)
		if err != nil {
			cancel()
			return errors.New("cannot connect to catalog")
		}
		err = official.Sync(ctx, db, *apply)
		err = errors.Join(err, db.Close(ctx))
		cancel()
		if *interval == 0 {
			return err
		}
		if err != nil {
			log.Print(err)
		}
		time.Sleep(*interval)
	}
}
