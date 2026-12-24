package postgres

import (
	"context"
	"fmt"

	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ListStylePresetSummaries never selects private prompt or reference columns.
func (s *Store) ListStylePresetSummaries(ctx context.Context, actor identityapp.Principal, input application.ListStylePresetsInput) (application.StylePresetPage, error) {
	if s == nil || s.db == nil {
		return application.StylePresetPage{}, ErrUnavailable
	}
	if input.Limit < 1 || input.Limit > 200 {
		return application.StylePresetPage{}, application.ErrInvalidStylePresetList
	}
	var page application.StylePresetPage
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireScope(ctx, tx, actor, false); err != nil {
			return err
		}
		q := tx.Table("workspace.style_preset").
			Select("id, name, style_type, COALESCE(style_subtype, '') AS style_subtype").
			Where("owner_user_id IS NULL AND org_id = ? AND owner_scope_id = ? AND project_id IS NULL AND NOT is_delete",
				actor.OrgID, actor.ScopeID)
		if input.StyleType != "" {
			q = q.Where("style_type = ?", input.StyleType)
		}
		if input.StyleSubtype != "" {
			q = q.Where("style_subtype = ?", input.StyleSubtype)
		}
		if input.After != nil {
			q = q.Where("(name, id) > (?, ?)", input.After.Name, input.After.ID)
		}
		if err := q.Order("name, id").Limit(input.Limit + 1).Scan(&page.Items).Error; err != nil {
			return fmt.Errorf("read safe preset metadata: %w", err)
		}
		if len(page.Items) > input.Limit {
			page.Items = page.Items[:input.Limit]
			last := page.Items[len(page.Items)-1]
			page.Next = &application.StylePresetCursor{ID: last.ID, Name: last.Name}
		}
		return nil
	})
	if err != nil {
		return application.StylePresetPage{}, fmt.Errorf("style preset list transaction: %w", err)
	}
	return page, nil
}

var _ application.StylePresetSummaryStore = (*Store)(nil)
