// Command catalog-sync checks provider prices and optionally stages them for review.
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

func main() {
	apply := flag.Bool("apply", false, "append reference prices for review")
	interval := flag.Duration("interval", 0, "repeat after this duration (zero runs once)")
	flag.Parse()
	dsn := os.Getenv("GLOWLOOM_CATALOG_DSN")
	if dsn == "" || (*interval != 0 && *interval < time.Hour) {
		log.Fatal("set GLOWLOOM_CATALOG_DSN and use interval 0 or >=1h")
	}
	for {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		db, err := pgx.Connect(ctx, dsn)
		if err != nil {
			log.Fatal("cannot connect to catalog")
		}
		err = official.Sync(ctx, db, *apply)
		err = errors.Join(err, db.Close(ctx))
		cancel()
		if err != nil {
			log.Print(err)
			if *interval == 0 {
				os.Exit(1)
			}
		}
		if *interval == 0 {
			return
		}
		time.Sleep(*interval)
	}
}
