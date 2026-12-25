package official

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"

	"github.com/jackc/pgx/v5"
)

// Sync fetches official prices and optionally stages changes for review.
func Sync(ctx context.Context, db *pgx.Conn, apply bool) error {
	var failures []error
	for _, provider := range []string{ark, deep, open} {
		b, err := fetch(ctx, provider)
		if err == nil {
			err = stage(ctx, db, provider, b, apply)
		}
		if err != nil {
			failures = append(failures, fmt.Errorf("%s: %w", provider, err))
		}
	}
	return errors.Join(failures...)
}
func stage(ctx context.Context, db *pgx.Conn, provider string, b book, apply bool) error {
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	changed := 0
	if len(b) == 0 {
		return errShape
	}
	for _, id := range slices.Sorted(maps.Keys(b)) {
		raw, err := json.Marshal(b[id])
		if err != nil {
			return err
		}
		var result string
		if err = tx.QueryRow(ctx, "SELECT catalog.import_official_tariff($1,$2,$3,$4::jsonb)", provider, id, sources[provider], raw).Scan(&result); err != nil {
			return fmt.Errorf("%s: %w", id, err)
		}
		if result == "review" {
			changed++
			fmt.Printf("%s %s requires review\n", provider, id)
		}
	}
	if apply {
		if err = tx.Commit(ctx); err != nil {
			return err
		}
	}
	fmt.Printf("%s checked=%d changed=%d applied=%t\n", provider, len(b), changed, apply)
	return nil
}
