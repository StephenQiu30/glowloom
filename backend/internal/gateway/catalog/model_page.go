package catalog

import (
	"context"
	"fmt"
	"strings"

	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// ModelQuery filters and paginates gateway models.
type ModelQuery struct {
	Page       int    `form:"page,default=1" binding:"min=1"`
	PageSize   int    `form:"page_size,default=20" binding:"oneof=10 20 50"`
	Search     string `form:"search" binding:"max=256"`
	Capability string `form:"capability" binding:"omitempty,oneof=chat image video audio embedding"`
}

// GatewayModelPage contains matching models and pagination metadata.
type GatewayModelPage struct {
	Models   []model.LogicalModel `json:"models"`
	Total    int64                `json:"total"`
	Page     int                  `json:"page"`
	PageSize int                  `json:"page_size"`
}

func (s *Store) logicalModels(ctx context.Context) *gorm.DB {
	return s.db.WithContext(ctx).Table("ai.logical_model AS m").Where("m.archived_at IS NULL")
}

// ListModelPage returns the requested page of gateway models.
func (s *Store) ListModelPage(ctx context.Context, q ModelQuery) (GatewayModelPage, error) {
	if q.Page < 1 || q.PageSize < 1 || q.PageSize > 50 {
		return GatewayModelPage{}, fmt.Errorf("%w: invalid pagination", model.ErrInvalid)
	}
	db := s.logicalModels(ctx)
	if q.Capability != "" {
		db = db.Where("m.capability = ?", q.Capability)
	}
	if term := strings.TrimSpace(q.Search); term != "" {
		db = db.Where(`(strpos(lower(m.code),lower(?))>0 OR strpos(lower(m.name),lower(?))>0 OR EXISTS (
 SELECT 1 FROM ai.logical_model_route r JOIN ai.channel ch ON ch.id=r.channel_id
 WHERE r.revision_id=m.active_revision_id AND NOT r.upstream_delisted
 AND (strpos(lower(ch.name),lower(?))>0 OR strpos(lower(r.upstream_model_id),lower(?))>0)))`, term, term, term, term)
	}
	result := GatewayModelPage{Page: q.Page, PageSize: q.PageSize}
	if err := db.Session(&gorm.Session{}).Count(&result.Total).Error; err != nil {
		return GatewayModelPage{}, err
	}
	result.Page = min(q.Page, 1+int(max(result.Total-1, 0))/q.PageSize)
	models, err := s.loadLogicalModels(ctx, db.Limit(q.PageSize).Offset((result.Page-1)*q.PageSize), false)
	result.Models = models
	return result, err
}
