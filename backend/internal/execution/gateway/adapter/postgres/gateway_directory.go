package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// GatewayService describes one public model alias. Unpublished services have no release.
type GatewayService struct {
	PreferredPriority  *int       `json:"preferred_priority,omitempty"`
	AvailablePriority  *int       `json:"available_priority,omitempty"`
	LatestVerification *time.Time `json:"latest_verification,omitempty"`
	EarliestExpiry     *time.Time `json:"earliest_expiry,omitempty"`
	SampleRequest      *uuid.UUID `json:"sample_request,omitempty"`
	SampleAt           *time.Time `json:"sample_at,omitempty"`
	SampleResult       string     `json:"sample_result,omitempty"`
	SampleFailure      string     `json:"sample_failure,omitempty"`
	SampleFresh        bool       `json:"sample_fresh"`
	Members            *int64     `json:"members,omitempty"`
	EligibleMembers    *int64     `json:"eligible_members,omitempty"`
	Slots              *int64     `json:"slots,omitempty"`
	RPM                *int64     `json:"rpm,omitempty"`
	RecentRequests     int64      `json:"recent_requests"`
	Settled            int64      `json:"settled"`
	Active             int64      `json:"active"`
	Uncertain          int64      `json:"uncertain"`
	LastRequest        *time.Time `json:"last_request,omitempty"`
	SampledAt          time.Time  `json:"sampled_at"`
	ModelID            uuid.UUID  `json:"model_id"`
	Code               string     `json:"code"`
	Name               string     `json:"name"`
	Capability         string     `json:"capability"`
	Enabled            bool       `json:"enabled"`
	ReleaseID          *uuid.UUID `json:"primary_member_id,omitempty"`
	Driver             string     `json:"driver,omitempty"`
	Configured         bool       `json:"configured"`
	Strategy           string     `json:"strategy"`
	MaxAttempts        int        `json:"max_attempts"`
	ActiveGrants       int64      `json:"active_grants"`
}

// GatewayReviewedOption is metadata only. No endpoint, account material or credential fingerprint is included.
type GatewayReviewedOption struct {
	RouteID        uuid.UUID `json:"route_id"`
	ChannelID      uuid.UUID `json:"channel_id"`
	ChannelName    string    `json:"channel_name"`
	CredentialID   uuid.UUID `json:"credential_id"`
	CredentialName string    `json:"credential_name"`
	UpstreamID     string    `json:"upstream_id"`
	MaxConcurrency int       `json:"max_concurrency"`
	RPMLimit       int       `json:"rpm_limit"`
	ExpiresAt      time.Time `json:"expires_at"`
}

// GatewayReviewedMember refers to immutable review evidence, with current eligibility recalculated.
type GatewayReviewedMember struct {
	MemberReleaseID uuid.UUID `json:"member_id"`
	RouteID         uuid.UUID `json:"route_id"`
	ChannelID       uuid.UUID `json:"channel_id"`
	ChannelName     string    `json:"channel_name"`
	CredentialID    uuid.UUID `json:"credential_id"`
	CredentialName  string    `json:"credential_name"`
	UpstreamID      string    `json:"upstream_id"`
	MaxConcurrency  int       `json:"max_concurrency"`
	RPMLimit        int       `json:"rpm_limit"`
	VerifiedAt      time.Time `json:"verified_at"`
	ExpiresAt       time.Time `json:"expires_at"`
	Eligible        bool      `json:"eligible"`
}

// GatewayDirectory contains available resources and only the current selection.
type GatewayDirectory struct {
	Service  GatewayService          `json:"service"`
	Reviewed []GatewayReviewedMember `json:"reviewed"`
	Options  []GatewayReviewedOption `json:"options"`
	Members  []GatewayMember         `json:"members"`
}

func serviceQuery(tx *gorm.DB) *gorm.DB {
	return tx.Table("ai.logical_model AS m").
		Select(`m.id AS model_id,m.code,m.name,m.capability,m.enabled,l.id AS release_id,
        s.driver_version AS driver,p.model_id IS NOT NULL AS configured,
        coalesce(p.strategy,'priority') AS strategy,coalesce(p.max_attempts,1) AS max_attempts,
        cap.preferred_priority,cap.available_priority,cap.latest_verification,cap.earliest_expiry,
        sample.sample_at,sample.sample_request,sample.sample_result,sample.sample_failure,
        coalesce(sample.sample_at BETWEEN statement_timestamp()-interval '5 minutes' AND statement_timestamp(),false) sample_fresh,
        (SELECT count(*) FROM ai.integration_grant g WHERE NOT g.revoked AND g.expires_at>clock_timestamp()
             AND g.model_ids @> jsonb_build_array(m.id::text)) AS active_grants,cap.members,cap.eligible_members,cap.slots,cap.rpm,activity.recent_requests,activity.settled,activity.last_request,queue.active,queue.uncertain,statement_timestamp() sampled_at`).
		Joins("LEFT JOIN ai.model_release l ON l.id=m.current_release_id AND l.revision_id=m.active_revision_id").
		Joins("LEFT JOIN ai.mode_spec s ON s.id=l.mode_spec_id").
		Joins("LEFT JOIN ai.gateway_capacity cap ON cap.release_id=l.id").
		Joins(`LEFT JOIN LATERAL (
            SELECT a.request_id sample_request,coalesce(a.received_at,a.started_at) sample_at,
              CASE WHEN a.state='reconciled' THEN 'reconciled'
                   WHEN a.receipt->>'delivery_failed'='true' THEN 'delivery_failed'
                   WHEN a.state='received' AND a.receipt IS NOT NULL THEN 'receipt'
                   WHEN a.state='not_sent' THEN coalesce(fp.kind,'not_sent')
                   ELSE 'unknown' END sample_result,fp.reason sample_failure
            FROM ai.attempt a LEFT JOIN ai.gateway_failure_proof fp ON fp.attempt_id=a.id
            WHERE a.release_id=l.id AND a.state IN ('not_sent','received','unknown','reconciled')
            ORDER BY coalesce(a.received_at,a.started_at) DESC,a.id DESC LIMIT 1) sample ON true`).
		Joins("LEFT JOIN LATERAL (SELECT count(*) recent_requests,count(*) FILTER(WHERE state='settled') settled,max(created_at) last_request FROM ai.request WHERE model_id=m.id AND created_at>=statement_timestamp()-interval '5 minutes') activity ON true").
		Joins("LEFT JOIN LATERAL (SELECT count(*) FILTER(WHERE state<>'unknown') active,count(*) FILTER(WHERE state='unknown') uncertain FROM ai.request WHERE model_id=m.id AND state IN ('sending','pending','received','unknown')) queue ON true").
		Joins("LEFT JOIN ai.gateway_policy p ON p.release_id=l.id").
		Where("m.archived_at IS NULL")
}

// GatewayServices lists active and draft aliases, never assuming they have been probed.
func (s *Store) GatewayServices(ctx context.Context) ([]GatewayService, error) {
	out := []GatewayService{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		return serviceQuery(tx).Order("l.id IS NULL,m.sort_order,m.code").Limit(1000).Scan(&out).Error
	})
	return out, err
}

// GatewayDirectory returns the current routing choices for a service.
func (s *Store) GatewayDirectory(ctx context.Context, model uuid.UUID) (GatewayDirectory, error) {
	empty := GatewayDirectory{Reviewed: []GatewayReviewedMember{}, Options: []GatewayReviewedOption{}, Members: []GatewayMember{}}
	if model == uuid.Nil {
		return empty, domain.ErrInvalid
	}
	var out GatewayDirectory
	err := platformdb.ReadSnapshot(ctx, s.db, func(tx *gorm.DB) error {
		out = empty
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		q := serviceQuery(tx).Where("m.id=?", model).Scan(&out.Service)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrConflict
		}
		if out.Service.Capability != "chat" || out.Service.ReleaseID == nil {
			return nil
		}
		release := *out.Service.ReleaseID
		if err := tx.Table("ai.gateway_member_option").
			Select("route_id, channel_id, channel_name, credential_id, credential_name, upstream_id,max_concurrency,rpm_limit,expires_at").
			Where("release_id=?", release).Order("channel_name,credential_name,credential_id").Limit(256).Scan(&out.Options).Error; err != nil {
			return err
		}
		// One choice per credential and route. A stale selection must not
		// hide fresh verification. Keep the actual selection in Members until save.
		if err := tx.Table("ai.model_release AS l").
			Select(`DISTINCT ON (l.credential_id,l.route_id) l.id AS member_release_id,l.route_id,v.channel_id,ch.name AS channel_name,
                l.credential_id,c.name AS credential_name,v.upstream_id,c.max_concurrency,c.rpm_limit,v.verified_at,
                least(v.expires_at,p.valid_until,s.valid_until) AS expires_at,
                (o.credential_id IS NOT NULL AND o.key_fingerprint=v.key_fingerprint AND o.quota_group=v.quota_group
                 AND v.base_url=o.base_url AND v.upstream_id=o.upstream_id
                 AND clock_timestamp() BETWEEN v.verified_at AND v.expires_at AND p.valid_from<=clock_timestamp()
                 AND p.valid_until>clock_timestamp()) AS eligible`).
			Joins("JOIN ai.model_release live ON live.id=? AND live.sale_version_id=l.sale_version_id AND live.mode_spec_id=l.mode_spec_id", release).
			Joins("LEFT JOIN ai.gateway_policy_member selected ON selected.release_id=live.id AND selected.member_release_id=l.id").
			Joins("JOIN ai.route_verification v ON v.id=l.verification_id").
			Joins("JOIN ai.channel ch ON ch.id=v.channel_id JOIN ai.channel_credential c ON c.id=l.credential_id").
			Joins("JOIN ai.tariff_version p ON p.id=l.purchase_version_id JOIN ai.tariff_version s ON s.id=l.sale_version_id").
			Joins("LEFT JOIN ai.gateway_member_option o ON o.release_id=live.id AND o.route_id=l.route_id AND o.credential_id=l.credential_id").
			Order("l.credential_id,l.route_id,eligible DESC NULLS LAST,selected.member_release_id NULLS LAST,l.published_at DESC,l.id").Limit(256).Scan(&out.Reviewed).Error; err != nil {
			return err
		}
		var members []gatewayMemberRow
		if err := tx.Where("release_id=?", release).Order("priority,member_release_id").Find(&members).Error; err != nil {
			return err
		}
		for _, m := range members {
			out.Members = append(out.Members, GatewayMember{MemberReleaseID: m.MemberReleaseID, Priority: m.Priority, Preference: m.Preference})
		}
		return nil
	})
	return out, err
}
