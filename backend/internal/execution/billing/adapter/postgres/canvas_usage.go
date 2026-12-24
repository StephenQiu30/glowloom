package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ReadCanvasUsage joins immutable operation origin to the owning ledger after project authorization.
// The caller holds a repeatable-read transaction; no reservations or overage are user charges.
func (s *Store) ReadCanvasUsage(ctx context.Context, actor identity.Principal, project, canvas uuid.UUID, page, size int) (application.CanvasUsage, error) {
	result := application.CanvasUsage{Entries: []application.CanvasCharge{}}
	if page < 1 || page > 10000 || size < 1 || size > 100 {
		return result, identity.ErrForbidden
	}
	tx := s.db.WithContext(ctx)
	if err := s.requireProject(tx, actor, project, false); err != nil {
		return result, err
	}
	var totals struct{ TaskCount, SettledMicros string }
	const origin = `o.project_id = ? AND o.origin = 'canvas' AND o.source_context->>'canvas_id' = ? AND o.confirmed_at IS NOT NULL`
	if err := tx.Table("operation.operation AS o").
		Select("count(*)::text AS task_count").
		Where(origin, project, canvas.String()).
		Scan(&totals).Error; err != nil {
		return result, err
	}
	result.TaskCount = totals.TaskCount
	chargesBase := tx.Table("billing.ledger_entry AS l").
		Joins("JOIN operation.operation AS o ON o.id = l.operation_id AND o.project_id = l.project_id").
		Where("l.project_id = ? AND l.entry_type = ? AND NOT l.is_delete", project, "settle").
		Where(origin, project, canvas.String())
	if err := chargesBase.Session(&gorm.Session{}).
		Select("COALESCE(sum(l.amount_micros),0)::text AS settled_micros").
		Scan(&totals).Error; err != nil {
		return result, err
	}
	if err := chargesBase.Session(&gorm.Session{}).
		Select("l.id, l.operation_id, l.amount_micros::text AS amount_micros, l.create_time AS created_at, COALESCE(l.model_key,'') AS model_key").
		Order("l.create_time DESC, l.id DESC").
		Limit(size + 1).
		Offset((page - 1) * size).
		Scan(&result.Entries).Error; err != nil {
		return result, err
	}
	result.SettledMicros = totals.SettledMicros
	if len(result.Entries) > size {
		next := page + 1
		result.NextPage = &next
		result.Entries = result.Entries[:size]
	}
	return result, nil
}
