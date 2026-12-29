package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// GatewayMember points at a reviewed purchase. No URLs or credentials are accepted here.
type GatewayMember struct {
	MemberReleaseID uuid.UUID `json:"member_id"`
	Priority        int       `json:"priority"`
	Preference      int       `json:"preference"`
}

// GatewaySettings replaces the routing choices for one logical service.
type GatewaySettings struct {
	ModelID     uuid.UUID       `json:"model_id"`
	Strategy    string          `json:"strategy"`
	MaxAttempts int             `json:"max_attempts"`
	Members     []GatewayMember `json:"members"`
}

// GatewayPolicy is the single current configuration for the service.
type GatewayPolicy struct {
	ModelID     uuid.UUID `json:"model_id" gorm:"primaryKey"`
	ReleaseID   uuid.UUID `json:"-"`
	Strategy    string    `json:"strategy"`
	MaxAttempts int       `json:"max_attempts"`
	ActorID     uuid.UUID `json:"actor_id"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// TableName maps settings to the single row owned by a service.
func (GatewayPolicy) TableName() string { return "ai.gateway_policy" }

type gatewayMemberRow struct {
	ReleaseID       uuid.UUID `gorm:"column:release_id"`
	MemberReleaseID uuid.UUID `gorm:"column:member_release_id"`
	ModeSpecID      uuid.UUID `gorm:"column:mode_spec_id"`
	SaleVersionID   uuid.UUID `gorm:"column:sale_version_id"`
	Priority        int       `gorm:"column:priority"`
	Preference      int       `gorm:"column:preference"`
	Concurrency     int32     `gorm:"column:concurrency"`
	RPM             int32     `gorm:"column:rpm"`
}

func (gatewayMemberRow) TableName() string { return "ai.gateway_policy_member" }

func currentGatewayPolicy(tx *gorm.DB, release uuid.UUID) (GatewayPolicy, error) {
	var p GatewayPolicy
	q := tx.Where("release_id=?", release).Limit(1).Find(&p)
	if q.Error != nil {
		return p, q.Error
	}
	if q.RowsAffected == 0 {
		p = GatewayPolicy{ReleaseID: release, Strategy: "priority", MaxAttempts: 1}
	}
	return p, nil
}

// serviceBinding resolves the active commercial terms internally. Callers
// configure an alias and cannot pick an older tariff or route binding.
func serviceBinding(tx *gorm.DB, model uuid.UUID, lock bool) (uuid.UUID, error) {
	var row struct{ CurrentReleaseID uuid.UUID }
	q := tx.Table("ai.logical_model").Select("current_release_id").
		Where("id=? AND enabled AND archived_at IS NULL AND capability='chat' AND current_release_id IS NOT NULL", model)
	if lock {
		q = q.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	r := q.Scan(&row)
	if r.Error != nil {
		return uuid.Nil, r.Error
	}
	if r.RowsAffected != 1 || row.CurrentReleaseID == uuid.Nil {
		return uuid.Nil, domain.ErrConflict
	}
	return row.CurrentReleaseID, nil
}

// SaveGatewayPolicy validates all members before replacing them atomically.
// Admission locks the service row in the same order, so an in-flight request
// cannot observe a mixture of two configurations.
func (s *Store) SaveGatewayPolicy(ctx context.Context, in GatewaySettings) (GatewayPolicy, error) {
	var out GatewayPolicy
	if !in.valid() {
		return out, domain.ErrInvalid
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		release, err := serviceBinding(tx, in.ModelID, true)
		if err != nil {
			return err
		}
		out = GatewayPolicy{ModelID: in.ModelID, ReleaseID: release, Strategy: in.Strategy, MaxAttempts: in.MaxAttempts, ActorID: s.actor.ID}
		members, err := compileGatewayMembers(tx, out, in.Members, nil)
		if err != nil {
			return err
		}
		existing := tx.Model(&GatewayPolicy{}).Select("release_id").Where("model_id=?", in.ModelID)
		if err := tx.Where("release_id IN (?)", existing).Delete(&gatewayMemberRow{}).Error; err != nil {
			return err
		}
		if err := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "model_id"}},
			DoUpdates: clause.AssignmentColumns([]string{"release_id", "strategy", "max_attempts", "actor_id", "updated_at"}),
		}).Create(&out).Error; err != nil {
			return err
		}
		return tx.Create(&members).Error
	})
	if err != nil {
		return GatewayPolicy{}, err
	}
	return out, nil
}

func compileGatewayMembers(tx *gorm.DB, p GatewayPolicy, spec []GatewayMember, preview *AgentDispatchPlan) ([]gatewayMemberRow, error) {
	terms, use := planPoolReserve, planPublish
	if preview != nil {
		terms, use = planPoolPreview, planPreview
	}
	base, _, err := loadPlan(tx, p.ReleaseID, terms)
	if err != nil {
		return nil, err
	}
	if base.Protocol != "chat" {
		return nil, domain.ErrInvalid
	}
	if preview != nil {
		preview.Model = base
		preview.Strategy = p.Strategy
		preview.DeadlineMS = base.DispatchWindow().Milliseconds()
	}
	rows := make([]gatewayMemberRow, 0, len(spec))
	seen := make(map[uuid.UUID]bool)
	limits := make(map[string][2]int32)
	for _, m := range spec {
		if m.MemberReleaseID == uuid.Nil || m.Priority < 0 || m.Priority > 10000 || m.Preference < 1 || m.Preference > 1000 {
			return nil, domain.ErrInvalid
		}
		model, r, err := loadMemberPlan(tx, p.ReleaseID, m.MemberReleaseID, use)
		if err != nil {
			return nil, err
		}
		if model.ID != base.ID || model.Release.ModeSpecID != base.Release.ModeSpecID || model.Release.SaleVersionID != base.Release.SaleVersionID ||
			model.PurchaseCap > base.PurchaseCap || seen[r.Credential] || r.MaxConcurrency <= 0 || r.RPMLimit <= 0 {
			return nil, domain.ErrConflict
		}
		pair := [2]int32{r.MaxConcurrency, r.RPMLimit}
		if prev, ok := limits[r.Group]; ok && prev != pair {
			return nil, domain.ErrConflict
		}
		if preview != nil {
			r.Priority = m.Priority
			preview.Candidates = append(preview.Candidates, AgentDispatchCandidate{MemberReleaseID: m.MemberReleaseID, PurchaseID: model.Release.PurchaseVersionID, Route: r, Preference: m.Preference, Concurrency: r.MaxConcurrency, RequestsPerMin: r.RPMLimit})
		}
		seen[r.Credential] = true
		limits[r.Group] = pair
		rows = append(rows, gatewayMemberRow{ReleaseID: p.ReleaseID, MemberReleaseID: m.MemberReleaseID, ModeSpecID: base.Release.ModeSpecID, SaleVersionID: base.Release.SaleVersionID, Priority: m.Priority, Preference: m.Preference, Concurrency: r.MaxConcurrency, RPM: r.RPMLimit})
	}
	return rows, nil
}

// A missing/expired member can be skipped. A failed database query cannot.
func eligibleGatewayMembers(tx *gorm.DB, base domain.Model, primary domain.Route, p GatewayPolicy) ([]AgentDispatchCandidate, error) {
	if p.ModelID == uuid.Nil {
		if primary.Credential == uuid.Nil {
			return nil, domain.ErrUnavailable
		}
		return []AgentDispatchCandidate{{MemberReleaseID: base.Release.ID, PurchaseID: base.Release.PurchaseVersionID, Route: primary, Preference: 100, Concurrency: primary.MaxConcurrency, RequestsPerMin: primary.RPMLimit}}, nil
	}
	var records []gatewayMemberRow
	if err := tx.Where("release_id=?", p.ReleaseID).Order("priority, member_release_id").Find(&records).Error; err != nil {
		return nil, err
	}
	result := make([]AgentDispatchCandidate, 0, len(records))
	for _, member := range records {
		m, r, err := loadMemberPlan(tx, p.ReleaseID, member.MemberReleaseID, planPublish)
		if errors.Is(err, domain.ErrUnavailable) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if m.PurchaseCap > base.PurchaseCap || r.MaxConcurrency != member.Concurrency || r.RPMLimit != member.RPM {
			continue
		}
		r.Priority = member.Priority
		result = append(result, AgentDispatchCandidate{MemberReleaseID: member.MemberReleaseID, PurchaseID: m.Release.PurchaseVersionID, Route: r, Preference: member.Preference, Concurrency: r.MaxConcurrency, RequestsPerMin: r.RPMLimit})
	}
	if len(result) == 0 {
		return nil, domain.ErrUnavailable
	}
	return result, nil
}

func (in GatewaySettings) valid() bool {
	return in.ModelID != uuid.Nil && (in.MaxAttempts == 1 || in.MaxAttempts == 2) && len(in.Members) >= in.MaxAttempts && len(in.Members) <= 32 && (in.Strategy == "capacity" || in.Strategy == "priority")
}

// PreviewGatewayPolicy runs an optional read-only simulation. It never
// opens credentials or reserves quota or funds.
func (s *Store) PreviewGatewayPolicy(ctx context.Context, in GatewaySettings) (AgentDispatchPlan, error) {
	var preview AgentDispatchPlan
	if !in.valid() {
		return preview, domain.ErrInvalid
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		release, err := serviceBinding(tx, in.ModelID, false)
		if err != nil {
			return err
		}
		p := GatewayPolicy{ModelID: in.ModelID, ReleaseID: release, Strategy: in.Strategy}
		_, err = compileGatewayMembers(tx, p, in.Members, &preview)
		return err
	})
	if err != nil {
		return AgentDispatchPlan{}, err
	}
	return preview, nil
}
