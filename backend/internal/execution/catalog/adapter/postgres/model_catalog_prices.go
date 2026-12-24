package postgres

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// loadModelCatalogPriceRules reads the exact published versions in the catalog snapshot.
func loadModelCatalogPriceRules(ctx context.Context, tx *gorm.DB, rows []modelCatalogRow) error {
	ids := make([]uuid.UUID, 0, len(rows))
	seen := make(map[uuid.UUID]struct{}, len(rows))
	for _, row := range rows {
		if row.PriceID == nil {
			continue
		}
		if _, exists := seen[*row.PriceID]; exists {
			continue
		}
		seen[*row.PriceID] = struct{}{}
		ids = append(ids, *row.PriceID)
	}
	if len(ids) == 0 {
		return nil
	}

	var dbRules []struct {
		ID   uuid.UUID
		Rule string
	}
	result := tx.WithContext(ctx).
		Table("catalog.price_rule_version").
		Select("id, rule::text AS rule").
		Where("id IN ? AND NOT is_delete", ids).
		Scan(&dbRules)
	if result.Error != nil {
		return fmt.Errorf("read current model price rules: %w", result.Error)
	}
	rules := make(map[uuid.UUID]string, len(dbRules))
	for _, row := range dbRules {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal([]byte(row.Rule), &fields); err != nil || fields == nil {
			return fmt.Errorf("read current model price rules: invalid rule for version %s", row.ID)
		}
		rules[row.ID] = row.Rule
	}
	for index := range rows {
		if rows[index].PriceID == nil {
			continue
		}
		rule, ok := rules[*rows[index].PriceID]
		if !ok {
			return fmt.Errorf("read current model price rules: version %s disappeared", *rows[index].PriceID)
		}
		rows[index].PriceRule = &rule
	}
	return nil
}
