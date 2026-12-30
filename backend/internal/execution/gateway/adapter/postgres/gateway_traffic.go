package postgres

import (
	"context"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// GatewayTrafficFilter uses an exclusive keyset cursor. The day bounds refer to
// creation time. The live timeline sorts by last update, so a new receipt surfaces.
type GatewayTrafficFilter struct {
	Window                                                                      string
	RequestID, ChannelID, ActorID, ScopeID, ProjectID, RunID, GrantID, BeforeID uuid.UUID
	Model, Origin, State                                                        string
	Since, Until, Before                                                        time.Time
	Limit                                                                       int
}

// GatewayEgress keeps a declared outbound target distinct from any supplier-reported model.
type GatewayEgress struct {
	ID                uuid.UUID  `json:"id"`
	RequestID         uuid.UUID  `json:"request_id"`
	AttemptNo         int        `json:"attempt_no"`
	RouteID           *uuid.UUID `json:"route_id,omitempty"`
	CredentialID      *uuid.UUID `json:"credential_id,omitempty"`
	ChannelID         *uuid.UUID `json:"channel_id,omitempty"`
	ChannelName       string     `json:"channel_name,omitempty"`
	Connector         string     `json:"connector,omitempty"`
	TargetModel       string     `json:"target_model,omitempty"`
	ResponseModel     string     `json:"response_model,omitempty"`
	Protocol          string     `json:"protocol,omitempty"`
	MemberReleaseID   *uuid.UUID `json:"member_release_id,omitempty"`
	PurchaseVersionID *uuid.UUID `json:"purchase_version_id,omitempty"`
	State             string     `json:"state"`
	ProofKind         string     `json:"proof_kind,omitempty"`
	FailureCode       string     `json:"failure_code,omitempty"`
	StartedAt         *time.Time `json:"started_at,omitempty"`
	FinishedAt        *time.Time `json:"finished_at,omitempty"`
	TTFTMS            *int64     `gorm:"column:ttft_ms" json:"ttft_ms,omitempty"`
	InputTokens       *int64     `json:"input_tokens,omitempty"`
	OutputTokens      *int64     `json:"output_tokens,omitempty"`
	PurchaseMicros    *int64     `json:"purchase_micros,omitempty"`
	PurchaseEstimated *bool      `json:"purchase_estimated,omitempty"`
	DeliveryFailed    *bool      `json:"delivery_failed,omitempty"`
	CachedTokens      *int64     `json:"cached_tokens,omitempty"`
}

// GatewayTrafficRow combines one logical request and zero or more recorded attempts.
type GatewayTrafficRow struct {
	RoutingGroup    string          `json:"routing_group,omitempty"`
	ID              uuid.UUID       `json:"id"`
	CreatedAt       time.Time       `json:"created_at"`
	UpdatedAt       time.Time       `json:"updated_at"`
	Origin          string          `json:"origin"`
	ActorID         *uuid.UUID      `json:"actor_id,omitempty"`
	ScopeID         *uuid.UUID      `json:"scope_id,omitempty"`
	ProjectID       *uuid.UUID      `json:"project_id,omitempty"`
	RunID           *uuid.UUID      `json:"run_id,omitempty"`
	GrantID         *uuid.UUID      `json:"grant_id,omitempty"`
	ConsumerName    string          `json:"consumer_name,omitempty"`
	ModelID         *uuid.UUID      `json:"model_id,omitempty"`
	ReleaseID       *uuid.UUID      `json:"release_id,omitempty"`
	ModelCode       string          `json:"model_code,omitempty"`
	Protocol        string          `json:"protocol,omitempty"`
	Capability      string          `json:"capability,omitempty"`
	Stream          bool            `json:"stream"`
	State           string          `json:"state"`
	ReservedCredits *int64          `json:"reserved_credits,omitempty"`
	ChargedCredits  *int64          `json:"charged_credits,omitempty"`
	ReleasedCredits *int64          `json:"released_credits,omitempty"`
	HoldClosed      *bool           `json:"hold_closed,omitempty"`
	SaleMicros      *int64          `json:"sale_micros,omitempty"`
	Source          string          `json:"source"`
	Strategy        string          `json:"strategy,omitempty"`
	Attempts        []GatewayEgress `json:"attempts" gorm:"-"`
}

// GatewayTrafficPage does not infer success, charges or reroutes from technical ingress events.
type GatewayTrafficPage struct {
	Summary *GatewayTrafficSummary `json:"summary,omitempty"`
	Items   []GatewayTrafficRow    `json:"items"`
	HasMore bool                   `json:"has_more"`
}

// GatewayTrafficSummary aggregates orders, not attempts. Purchases may be
// provisional. Unconfirmed receipts never turn into a zero-cost success.
type GatewayTrafficSummary struct {
	Switched        int64  `gorm:"column:switched" json:"switched"`
	Recovered       int64  `gorm:"column:recovered" json:"recovered"`
	LimitedAttempts int64  `gorm:"column:limited_attempts" json:"limited_attempts"`
	TTFTSamples     int64  `gorm:"column:ttft_samples" json:"ttft_samples"`
	P50MS           *int64 `gorm:"column:p50_ms" json:"p50_ms,omitempty"`
	P95MS           *int64 `gorm:"column:p95_ms" json:"p95_ms,omitempty"`

	Since          time.Time `json:"since"`
	Until          time.Time `json:"until"`
	Requests       int64     `json:"requests"`
	Rerouted       int64     `json:"rerouted"`
	Settled        int64     `json:"settled"`
	Uncertain      int64     `json:"uncertain"`
	Released       int64     `json:"released"`
	Failed         int64     `json:"failed"`
	ChargedCredits int64     `json:"charged_credits"`
	SaleMicros     *int64    `json:"sale_micros,omitempty"`
	PurchaseMicros *int64    `json:"purchase_micros,omitempty"`
	Provisional    int64     `json:"provisional"`
	AvgMS          *int64    `gorm:"column:avg_ms" json:"avg_ms,omitempty"`
}

// No unbounded scans on console refresh. A browser can pin the exact
// half-open interval for a local calendar day or for cursor pagination.
func (f *GatewayTrafficFilter) bound(now time.Time) error {
	switch f.Window {
	case "":
		return nil
	case "range":
		if f.Since.IsZero() || f.Until.IsZero() || f.Until.Sub(f.Since) > 26*time.Hour {
			return domain.ErrInvalid
		}
	case "5m", "1h", "24h":
		if !f.Since.IsZero() || !f.Until.IsZero() {
			return domain.ErrInvalid
		}
		duration, _ := time.ParseDuration(f.Window)
		f.Since, f.Until = now.Add(-duration), now
	default:
		return domain.ErrInvalid
	}
	return nil
}

func (f GatewayTrafficFilter) summarize(tx *gorm.DB) (*GatewayTrafficSummary, error) {
	var out GatewayTrafficSummary
	q := f.filtered(tx).Joins(`LEFT JOIN LATERAL (
	    SELECT count(*) AS n, sum(e.purchase_micros) AS cost,
	           bool_or(e.purchase_estimated) AS estimated,
	           bool_or(e.delivery_failed) AS failed,
             count(*) FILTER (WHERE e.failure_code='provider_rate_limited') AS limited,
             count(distinct e.channel_id)>1 OR count(distinct e.credential_id)>1 AS switched,
             (array_agg(e.ttft_ms ORDER BY e.attempt_no DESC))[1] AS ttft
	    FROM ai.gateway_egress e WHERE e.request_id=t.id
	) a ON true`)
	err := q.Select(`count(*) AS requests,
		count(*) FILTER (WHERE a.n>1) AS rerouted,
        count(*) FILTER (WHERE a.switched) AS switched,
        count(*) FILTER (WHERE a.switched AND t.state='settled' AND NOT coalesce(a.failed,false)) AS recovered,
        coalesce(sum(a.limited),0) AS limited_attempts,
        count(a.ttft) FILTER (WHERE a.ttft>0) AS ttft_samples,
        percentile_disc(0.5) WITHIN GROUP (ORDER BY a.ttft) FILTER (WHERE a.ttft>0) AS p50_ms,
        percentile_disc(0.95) WITHIN GROUP (ORDER BY a.ttft) FILTER (WHERE a.ttft>0) AS p95_ms,
		count(*) FILTER (WHERE t.state='settled') AS settled,
		count(*) FILTER (WHERE t.state='unknown') AS uncertain,
		count(*) FILTER (WHERE t.state='released') AS released,
		count(*) FILTER (WHERE t.state='failed' OR a.failed) AS failed,
		coalesce(sum(t.charged_credits),0) AS charged_credits,
		sum(t.sale_micros) FILTER (WHERE t.state='settled') AS sale_micros,
		sum(a.cost) AS purchase_micros,
		count(*) FILTER (WHERE a.estimated OR (a.cost IS NULL AND t.state='settled')) AS provisional,
		round(avg(extract(epoch FROM t.updated_at-t.created_at)*1000)
		      FILTER (WHERE t.state IN ('failed','released','settled')))::bigint AS avg_ms`).Scan(&out).Error
	out.Since, out.Until = f.Since, f.Until
	return &out, err
}

// GatewayConsoleAccess verifies an active administrator session before querying another service.
func (s *Store) GatewayConsoleAccess(ctx context.Context) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true)
	})
}

func (f GatewayTrafficFilter) filtered(tx *gorm.DB) *gorm.DB {
	q := tx.Table("ai.gateway_traffic AS t")
	for _, pair := range []struct {
		column string
		value  uuid.UUID
	}{
		{"t.id", f.RequestID}, {"t.actor_id", f.ActorID}, {"t.scope_id", f.ScopeID},
		{"t.project_id", f.ProjectID}, {"t.run_id", f.RunID}, {"t.grant_id", f.GrantID},
	} {
		if pair.value != uuid.Nil {
			q = q.Where(pair.column+"=?", pair.value)
		}
	}
	if f.ChannelID != uuid.Nil {
		sub := tx.Table("ai.gateway_egress AS e").Select("1").Where("e.request_id=t.id AND e.channel_id=?", f.ChannelID)
		q = q.Where("EXISTS (?)", sub)
	}
	if f.Model != "" {
		q = q.Where("t.model_code=?", f.Model)
	}
	if f.Origin != "" {
		q = q.Where("t.origin=?", f.Origin)
	}
	if f.State != "" {
		q = q.Where("t.state=?", f.State)
	}
	if !f.Since.IsZero() {
		q = q.Where("t.created_at>=?", f.Since)
	}
	if !f.Until.IsZero() {
		q = q.Where("t.created_at<?", f.Until)
	}
	return q
}

func (f GatewayTrafficFilter) query(tx *gorm.DB) *gorm.DB {
	q := f.filtered(tx)
	if !f.Before.IsZero() {
		q = q.Where("(t.updated_at,t.id)<(?,?)", f.Before, f.BeforeID)
	}
	return q.Order("t.updated_at DESC,t.id DESC").Limit(f.Limit + 1)
}

// GatewayTraffic reads both ledger generations and the optional window totals from one snapshot.
func (s *Store) GatewayTraffic(ctx context.Context, f GatewayTrafficFilter) (GatewayTrafficPage, error) {
	page := GatewayTrafficPage{Items: []GatewayTrafficRow{}}
	if err := f.bound(time.Now().UTC().Truncate(time.Microsecond)); err != nil {
		return page, err
	}
	if f.Limit == 0 {
		f.Limit = 50
	}
	if f.Limit < 1 || f.Limit > 100 || f.Before.IsZero() != (f.BeforeID == uuid.Nil) ||
		(!f.Since.IsZero() && !f.Until.IsZero() && !f.Since.Before(f.Until)) ||
		len(f.Model) > 256 || len(f.Origin) > 64 || len(f.State) > 48 || strings.ContainsRune(f.Model+f.Origin+f.State, 0) {
		return page, domain.ErrInvalid
	}
	err := platformdb.ReadSnapshot(ctx, s.db, func(tx *gorm.DB) error {
		page = GatewayTrafficPage{Items: []GatewayTrafficRow{}}
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if f.Window != "" {
			var err error
			page.Summary, err = f.summarize(tx)
			if err != nil {
				return err
			}
		}
		if err := f.query(tx).Select("t.*, (SELECT contract->>'routing_group' FROM ai.request WHERE id=t.id) AS routing_group").Scan(&page.Items).Error; err != nil {
			return err
		}
		if len(page.Items) > f.Limit {
			page.Items = page.Items[:f.Limit]
			page.HasMore = true
		}
		if len(page.Items) == 0 {
			return nil
		}
		ids := make([]uuid.UUID, len(page.Items))
		for i := range page.Items {
			ids[i] = page.Items[i].ID
		}
		attempts := []GatewayEgress{}
		if err := tx.Table("ai.gateway_egress").Where("request_id IN ?", ids).Order("request_id,attempt_no").Scan(&attempts).Error; err != nil {
			return err
		}
		byRequest := make(map[uuid.UUID][]GatewayEgress, len(ids))
		for _, id := range ids {
			byRequest[id] = []GatewayEgress{}
		}
		for _, row := range attempts {
			byRequest[row.RequestID] = append(byRequest[row.RequestID], row)
		}
		for i, id := range ids {
			page.Items[i].Attempts = byRequest[id]
		}
		return nil
	})
	return page, err
}
