// Package postgres reads audit records within an explicit organization scope.
package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/audit/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/audit/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

var (
	// ErrOrgIDRequired prevents an unscoped audit query.
	ErrOrgIDRequired = errors.New("audit organization ID is required")
	// ErrInvalidLimit prevents unbounded audit pages.
	ErrInvalidLimit = errors.New("audit page limit must be between 1 and 100")
	// ErrInvalidRange means the upper time bound is not after the lower bound.
	ErrInvalidRange = errors.New("audit time range is invalid")
	// ErrInvalidCursor means the page cursor is incomplete.
	ErrInvalidCursor = errors.New("audit page cursor is invalid")
	// ErrNotFound means the record is not visible in the requested organization.
	ErrNotFound = errors.New("audit record not found")
)

type auditLogRecord struct {
	ID         uuid.UUID         `gorm:"column:id;type:uuid"`
	OrgID      uuid.UUID         `gorm:"column:org_id;type:uuid"`
	ProjectID  *uuid.UUID        `gorm:"column:project_id;type:uuid"`
	ActorID    *uuid.UUID        `gorm:"column:actor_id;type:uuid"`
	ActorKind  string            `gorm:"column:actor_kind"`
	Action     string            `gorm:"column:action"`
	ObjectType string            `gorm:"column:object_type"`
	ObjectID   string            `gorm:"column:object_id"`
	Before     *platformdb.JSONB `gorm:"column:before;type:jsonb"`
	After      *platformdb.JSONB `gorm:"column:after;type:jsonb"`
	RequestID  string            `gorm:"column:request_id"`
	TraceID    string            `gorm:"column:trace_id"`
	IP         *string           `gorm:"column:ip;type:inet"`
	CreateTime time.Time         `gorm:"column:create_time"`
}

func (auditLogRecord) TableName() string { return "audit.audit_log" }

const auditSelectColumns = `id, org_id, project_id, actor_id, actor_kind, action,
	object_type, object_id, before, after, request_id, trace_id,
	COALESCE(ip::text, '') AS ip, create_time`

// Store reads audit records; authorization is checked before calling it.
type Store struct {
	db     *gorm.DB
	actors func(*gorm.DB) application.ActorAccess
}

// NewStore injects the database handle used for audit queries.
func NewStore(db *gorm.DB) *Store {
	return &Store{db: db}
}

// Insert appends a validated audit record. Callers may inject a transaction so
// the audit row and its processed-event marker commit together.
func (s *Store) Insert(ctx context.Context, record domain.Record) error {
	row := auditLogRecord{
		ID:         record.ID,
		OrgID:      record.OrgID,
		ProjectID:  record.ProjectID,
		ActorID:    record.ActorID,
		ActorKind:  record.ActorKind,
		Action:     record.Action,
		ObjectType: record.ObjectType,
		ObjectID:   record.ObjectID,
		RequestID:  record.RequestID,
		TraceID:    record.TraceID,
		CreateTime: record.CreateTime.UTC(),
	}
	if len(record.Before) > 0 {
		before := platformdb.JSONB(record.Before)
		row.Before = &before
	}
	if len(record.After) > 0 {
		after := platformdb.JSONB(record.After)
		row.After = &after
	}
	if record.IP != "" {
		ip := record.IP
		row.IP = &ip
	}
	result := s.db.WithContext(ctx).Create(&row)
	if result.Error != nil {
		return fmt.Errorf("insert audit record: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return fmt.Errorf("insert audit record: inserted %d rows", result.RowsAffected)
	}
	return nil
}

// Get returns one record only when it belongs to orgID.
func (s *Store) Get(ctx context.Context, orgID, recordID uuid.UUID) (domain.Record, error) {
	if orgID == uuid.Nil {
		return domain.Record{}, ErrOrgIDRequired
	}
	var record domain.Record
	result := s.db.WithContext(ctx).
		Model(&auditLogRecord{}).
		Select(auditSelectColumns).
		Where("org_id = ? AND id = ?", orgID, recordID).
		Order("create_time DESC").
		Limit(1).
		Scan(&record)
	if result.Error != nil {
		return domain.Record{}, fmt.Errorf("get audit record: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return domain.Record{}, ErrNotFound
	}
	return record, nil
}

// List returns newest-first records under the required organization scope.
func (s *Store) List(ctx context.Context, orgID uuid.UUID, filter domain.Filter) (domain.Page, error) {
	if orgID == uuid.Nil {
		return domain.Page{}, ErrOrgIDRequired
	}
	if filter.Limit < 1 || filter.Limit > 100 {
		return domain.Page{}, ErrInvalidLimit
	}
	if !filter.From.IsZero() && !filter.To.IsZero() && !filter.From.Before(filter.To) {
		return domain.Page{}, ErrInvalidRange
	}
	if filter.Before != nil && (filter.Before.ID == uuid.Nil || filter.Before.CreateTime.IsZero()) {
		return domain.Page{}, ErrInvalidCursor
	}

	query := s.db.WithContext(ctx).
		Model(&auditLogRecord{}).
		Select(auditSelectColumns).
		Where("org_id = ?", orgID)
	if !filter.From.IsZero() {
		query = query.Where("create_time >= ?", filter.From.UTC())
	}
	if !filter.To.IsZero() {
		query = query.Where("create_time < ?", filter.To.UTC())
	}
	if filter.ActorID != nil {
		query = query.Where("actor_id = ?", *filter.ActorID)
	}
	if filter.ProjectID != nil {
		query = query.Where("project_id = ?", *filter.ProjectID)
	}
	if filter.ObjectType != "" {
		query = query.Where("object_type = ?", filter.ObjectType)
	}
	if filter.Action != "" {
		query = query.Where("action = ?", filter.Action)
	}
	if filter.Before != nil {
		query = query.Where("(create_time, id) < (?, ?)", filter.Before.CreateTime.UTC(), filter.Before.ID)
	}
	records := make([]domain.Record, 0)
	if err := query.Order("create_time DESC, id DESC").Limit(filter.Limit + 1).Scan(&records).Error; err != nil {
		return domain.Page{}, fmt.Errorf("list audit records: %w", err)
	}
	page := domain.Page{Items: records}
	if len(records) > filter.Limit {
		page.Items = records[:filter.Limit]
		last := page.Items[len(page.Items)-1]
		page.Next = &domain.Cursor{CreateTime: last.CreateTime, ID: last.ID}
	}
	return page, nil
}
