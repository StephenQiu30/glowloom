package postgres

import (
	"context"
	"crypto/sha256"
	"database/sql/driver"
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// RoutingTarget assigns one authorized model its priority and relative weight.
type RoutingTarget struct {
	ModelID  uuid.UUID `json:"model_id"`
	Weight   int       `json:"weight"`
	Priority int       `json:"priority"`
}

// RoutingTargets stores a group’s manual model selection as JSONB.
type RoutingTargets []RoutingTarget

// Value encodes an empty selection as a JSON array.
func (m RoutingTargets) Value() (driver.Value, error) {
	if m == nil {
		return "[]", nil
	}
	raw, err := json.Marshal(m)
	if err != nil {
		return nil, err
	}
	return platformdb.JSONB(raw).Value()
}

// Scan reads the persisted model selection.
func (m *RoutingTargets) Scan(src any) error {
	var raw platformdb.JSONB
	if err := raw.Scan(src); err != nil {
		return err
	}
	return json.Unmarshal(raw, m)
}

// RoutingGroup defines an SDK alias backed by manual or matching models.
type RoutingGroup struct {
	Code      string         `json:"code" gorm:"column:code;primaryKey"`
	Name      string         `json:"name" gorm:"column:name"`
	Enabled   bool           `json:"enabled" gorm:"column:enabled"`
	Strategy  string         `json:"strategy" gorm:"column:strategy"`
	Pattern   string         `json:"pattern" gorm:"column:pattern"`
	Members   RoutingTargets `json:"members" gorm:"column:members;type:jsonb"`
	ActorID   uuid.UUID      `json:"-" gorm:"column:actor_id"`
	UpdatedAt time.Time      `json:"-" gorm:"column:updated_at"`
}

// TableName identifies the routing configuration table.
func (RoutingGroup) TableName() string { return "ai.routing_group" }

var groupCode = regexp.MustCompile(`^group/[a-z0-9][a-z0-9_-]{0,47}$`)

// RoutingGroups lists platform aliases for administrators.
func (s *Store) RoutingGroups(ctx context.Context) ([]RoutingGroup, error) {
	rows := []RoutingGroup{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		return tx.Order("code").Find(&rows).Error
	})
	return rows, err
}

// SaveRoutingGroup validates and creates or updates a single alias.
func (s *Store) SaveRoutingGroup(ctx context.Context, g RoutingGroup, create bool) (RoutingGroup, error) {
	g.Name = strings.TrimSpace(g.Name)
	g.Pattern = strings.TrimSpace(g.Pattern)
	if !groupCode.MatchString(g.Code) || g.Name == "" || len([]rune(g.Name)) > 64 || len(g.Pattern) > 96 || (g.Strategy != "priority" && g.Strategy != "capacity" && g.Strategy != "weighted") || len(g.Members) > 32 || (g.Pattern == "") == (len(g.Members) == 0) {
		return g, domain.ErrInvalid
	}
	ids := map[uuid.UUID]bool{}
	for _, m := range g.Members {
		if m.ModelID == uuid.Nil || ids[m.ModelID] || m.Weight < 1 || m.Weight > 1000 || m.Priority < 0 || m.Priority > 10000 {
			return g, domain.ErrInvalid
		}
		ids[m.ModelID] = true
	}
	if g.Members == nil {
		g.Members = []RoutingTarget{}
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		var count int64
		for _, table := range []string{"ai.logical_model", "ai.model_current"} {
			field := "code"
			if table == "ai.model_current" {
				field = "name"
			}
			if err := tx.Table(table).Where(field+"=?", g.Code).Count(&count).Error; err != nil {
				return err
			}
			if count > 0 {
				return domain.ErrConflict
			}
		}
		if g.Enabled && len(ids) > 0 {
			list := []uuid.UUID{}
			for id := range ids {
				list = append(list, id)
			}
			if err := tx.Table("ai.logical_model").Where("id IN ? AND capability='chat' AND archived_at IS NULL AND current_release_id IS NOT NULL", list).Count(&count).Error; err != nil {
				return err
			}
			if int(count) != len(ids) {
				return domain.ErrConflict
			}
		}
		g.ActorID = s.actor.ID
		g.UpdatedAt = time.Now()
		if create {
			r := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&g)
			if r.Error != nil {
				return r.Error
			}
			if r.RowsAffected == 0 {
				return domain.ErrConflict
			}
			return nil
		}
		r := tx.Model(&g).Select("name", "enabled", "pattern", "members", "strategy", "actor_id", "updated_at").Updates(&g)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrConflict
		}
		return nil
	})
	return g, err
}

type groupOption struct {
	ID, CurrentReleaseID uuid.UUID
	Code                 string
	Slots, Active        int64
	rank                 float64
	priority             int
}

func (g RoutingGroup) order(options []groupOption, key string) []groupOption {
	targets := map[uuid.UUID]RoutingTarget{}
	for _, m := range g.Members {
		targets[m.ModelID] = m
	}
	out := []groupOption{}
	for _, o := range options {
		m, ok := targets[o.ID]
		if g.Pattern != "" {
			ok = strings.Contains(strings.ToLower(o.Code), strings.ToLower(g.Pattern))
			m.Weight = 1
		}
		if !ok {
			continue
		}
		o.priority = m.Priority
		weight := float64(m.Weight)
		if g.Strategy == "capacity" {
			free := o.Slots - o.Active
			if free <= 0 {
				continue
			}
			weight *= float64(free)
		}
		// Deterministic exponential race. New keys distribute traffic in proportion to weight.
		h := sha256.Sum256([]byte(key + o.ID.String()))
		o.rank = -math.Log((float64(binary.BigEndian.Uint64(h[:8])>>11)+1)/(1<<53)) / weight
		out = append(out, o)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.priority != b.priority {
			return a.priority < b.priority
		}
		if g.Strategy == "priority" || a.rank == b.rank {
			return a.Code < b.Code
		}
		return a.rank < b.rank
	})
	return out
}

// ResolveGroup only sees models authorized for this SDK grant. No upstream
// attempt is made here. A frozen quote or request always wins over edits.
func (s *Store) ResolveGroup(ctx context.Context, grant Integration, key, code string) (string, error) {
	var name string
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, grant.Scope, grant.Project, false); err != nil {
			return err
		}
		var old struct{ Name, Alias string }
		for _, table := range []string{"ai.request", "ai.quote"} {
			fields := "contract->>'name' AS name,contract->>'routing_group' AS alias"
			if table == "ai.quote" {
				fields = "contract->'Model'->>'name' AS name,contract->>'routing_group' AS alias"
			}
			r := tx.Table(table).Select(fields).Where("scope_id=? AND actor_id=? AND idempotency_key=? AND id=?", grant.Scope, grant.Actor.ID, key, uuid.NewSHA1(grant.ID, []byte("sdk/"+key))).Scan(&old)
			if r.Error != nil {
				return r.Error
			}
			if r.RowsAffected > 0 {
				if old.Alias != code {
					return domain.ErrConflict
				}
				name = old.Name
				return nil
			}
		}
		var g RoutingGroup
		r := tx.Where("code=? AND enabled", code).Limit(1).Find(&g)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 0 {
			return domain.ErrUnavailable
		}
		var options []groupOption
		q := tx.Table("ai.logical_model m").Select("m.id,m.code,m.current_release_id,cap.slots,(SELECT count(*) FROM ai.request r WHERE r.model_id=m.id AND r.state IN ('sending','pending','received')) AS active").
			Joins("JOIN ai.gateway_capacity cap ON cap.release_id=m.current_release_id AND cap.eligible_members>0").
			Joins("JOIN ai.integration_grant g ON g.model_ids @> jsonb_build_array(m.id::text)").
			Where("g.id=? AND g.scope_id=? AND NOT g.revoked AND g.expires_at>clock_timestamp() AND m.enabled AND m.archived_at IS NULL AND m.capability='chat'", grant.ID, grant.Scope)
		if grant.ModelID != uuid.Nil {
			q = q.Where("m.id=?", grant.ModelID)
		}
		if err := q.Scan(&options).Error; err != nil {
			return err
		}
		for _, o := range g.order(options, grant.ID.String()+key) {
			m, err := loadChatPreview(tx, o.CurrentReleaseID, s.approvedSDK)
			if errors.Is(err, domain.ErrUnavailable) {
				continue
			}
			if err != nil {
				return err
			}
			name = m.Name
			return nil
		}
		return domain.ErrUnavailable
	})
	return name, err
}
