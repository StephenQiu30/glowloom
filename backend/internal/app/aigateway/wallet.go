package aigateway

import (
	"context"
	"strconv"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// Wallet projects the one new account and event log into the existing workbench display contract.
func (r *Runtime) Wallet(ctx context.Context, a identity.Principal, cursor *uuid.UUID, limit int) (billing.WalletView, error) {
	var out billing.WalletView
	err := db.ReadSnapshot(ctx, r.DB, func(tx *gorm.DB) error {
		// Concurrent session refresh may invalidate the snapshot. Recheck access and rebuild the page together.
		out = billing.WalletView{Enabled: true, RestrictedCredits: "0", Entries: []billing.WalletEntry{}}
		if err := ReadAuthority(ctx, tx, a, a.ScopeID, uuid.Nil, false); err != nil {
			return err
		}
		var account struct {
			Payer, RedeemedToday     string
			Available, Held, Version int64
		}
		if err := tx.Table("workspace.creation_scope AS s").
			Select(`s.kind AS payer, coalesce(a.available, 0) AS available,
				coalesce(a.held, 0) AS held, coalesce(a.version, 0) AS version,
				(SELECT coalesce(sum(e.spent_delta), 0)::text FROM ai.credit_activity e
				 WHERE e.scope_id = s.id AND e.kind = 'settle'
				   AND e.created_at >= date_trunc('day', transaction_timestamp(), 'Asia/Shanghai')) AS redeemed_today`).
			Joins("LEFT JOIN ai.account AS a ON a.scope_id = s.id").
			Where("s.id = ?", a.ScopeID).
			Scan(&account).Error; err != nil {
			return err
		}
		out.Payer = account.Payer
		out.RedeemedToday = account.RedeemedToday
		out.Version = account.Version
		out.GeneralCredits = strconv.FormatInt(account.Available, 10)
		out.HeldCredits = strconv.FormatInt(account.Held, 10)
		allowed, err := pg.CanReadLedger(tx, a.ScopeID, a.ID)
		if err != nil {
			return err
		}
		if account.Payer == "team" {
			member, writable, err := pg.ReadMemberCredit(tx, a.ScopeID, a.ID)
			if err != nil {
				return err
			}
			available := member.Available(account.Available)
			if !writable {
				available = 0
			}
			out.Member = &billing.WalletMember{Available: strconv.FormatInt(available, 10), Spent: strconv.FormatInt(member.Spent, 10), Held: strconv.FormatInt(member.Held, 10), Paused: member.Paused}
			if member.Ceiling != nil {
				ceiling := strconv.FormatInt(*member.Ceiling, 10)
				out.Member.Ceiling = &ceiling
			}
			if !allowed {
				out.RedeemedToday = strconv.FormatInt(member.Today, 10)
				out.GeneralCredits = out.Member.Available
				out.HeldCredits = out.Member.Held
			}
		}
		out.HistoryAvailable = allowed
		if !allowed {
			return nil
		}
		var rows []struct {
			ID                                      uuid.UUID
			RequestID, GrantOrderID                 *uuid.UUID
			Kind, Origin, Capability, RequestState  string
			ModelKey                                *string
			AvailableDelta, SpentDelta              int64
			Reserved, Charged, HeldCharge, Released *int64
			CreatedAt                               time.Time
		}
		q := tx.Table("ai.money_event AS e").
			Select(`e.id, e.request_id, e.kind, e.available_delta, e.spent_delta, e.created_at,
				gr.order_id AS grant_order_id,
				CASE WHEN EXISTS(
					SELECT 1 FROM ai.money_event x WHERE x.request_id = e.request_id AND x.kind = 'correction'
				) THEN 'corrected' ELSE r.state END AS request_state,
				h.amount AS reserved, h.charged - h.extra_charged AS held_charge, h.released, h.charged,
				CASE WHEN gr.state = 'issued' THEN 'promotional' ELSE coalesce(r.origin, '') END AS origin,
				r.contract->>'capability' AS capability, r.contract->>'name' AS model_key`).
			Joins("LEFT JOIN ai.request AS r ON r.id = e.request_id AND r.scope_id = e.scope_id").
			Joins("LEFT JOIN ai.hold AS h ON h.request_id = r.id").
			Joins("LEFT JOIN ai.credit_grant_outcome AS gr ON gr.event_id = e.id").
			Where("e.scope_id = ? AND e.event_key NOT LIKE ?", a.ScopeID, "freeze/settlement/%")
		if cursor != nil {
			cursorSub := tx.Session(&gorm.Session{NewDB: true}).
				Table("ai.money_event").
				Select("created_at, id").
				Where("id = ? AND scope_id = ?", *cursor, a.ScopeID)
			q = q.Where("(e.created_at, e.id) < (?)", cursorSub)
		}
		if err := q.Order("e.created_at DESC, e.id DESC").Limit(limit + 1).Scan(&rows).Error; err != nil {
			return err
		}
		if len(rows) > limit {
			next := rows[limit-1].ID
			out.NextCursor = &next
			rows = rows[:limit]
		}
		for _, e := range rows {
			amount := e.AvailableDelta
			if e.Kind == "settle" {
				amount = -e.SpentDelta
			}
			item := billing.WalletEntry{
				ID: e.ID, Kind: e.Kind, Credits: strconv.FormatInt(amount, 10), Source: e.Origin,
				Capability: e.Capability, ModelKey: e.ModelKey, OperationID: e.RequestID,
				GrantOrderID: e.GrantOrderID, CreatedAt: e.CreatedAt,
			}
			if e.Reserved != nil && e.Charged != nil && e.HeldCharge != nil && e.Released != nil {
				item.RequestCharge = &billing.WalletRequestCharge{
					State:    e.RequestState,
					Reserved: strconv.FormatInt(*e.Reserved, 10),
					Held:     strconv.FormatInt(*e.Reserved-*e.HeldCharge-*e.Released, 10),
					Charged:  strconv.FormatInt(*e.Charged, 10),
					Released: strconv.FormatInt(*e.Released, 10),
				}
			}
			out.Entries = append(out.Entries, item)
		}
		return nil
	})
	if err != nil {
		return billing.WalletView{}, err
	}
	return out, nil
}

// PersonalCreditActivity always resolves the actor's personal payer, including when viewing a team.
func (r *Runtime) PersonalCreditActivity(ctx context.Context, actor identity.Principal, year int) (billing.PersonalCreditActivity, error) {
	out := billing.PersonalCreditActivity{Days: []billing.CreditDay{}}
	var (
		scopeID   uuid.UUID
		fromCache bool
	)
	err := r.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Lock settings, account and session before the personal mapping. Taking
		// a shared account lock first would deadlock concurrent session checks.
		if err := pgidentity.NewStore(tx).CheckSession(ctx, actor, time.Now); err != nil {
			return err
		}
		store := pgworkspace.NewScopeStore(tx, func(t *gorm.DB) workspace.ActorAccess { return pgidentity.NewStore(t) })
		id, err := store.PersonalScopeID(ctx, actor.ID)
		if err != nil {
			return err
		}
		scope, err := scopewire.ProvideScopeAccess(tx).Resolve(ctx, actor.ID, id, false)
		if err != nil {
			return err
		}
		if scope.Kind != "personal" || scope.OwnerUserID == nil || *scope.OwnerUserID != actor.ID {
			return identity.ErrForbidden
		}
		scopeID = id
		if r.HeatmapCache != nil {
			if cached, ok, cerr := r.HeatmapCache.GetPersonalActivity(ctx, id, year); cerr == nil && ok {
				out = cached
				fromCache = true
				return nil
			}
		}
		var calendar struct {
			Today           string
			Year, FirstYear int
		}
		if err := tx.Table("workspace.creation_scope AS s").
			Select(`to_char(local_today, 'YYYY-MM-DD') AS today,
				extract(year from local_today)::int AS year,
				extract(year from s.create_time AT TIME ZONE 'Asia/Shanghai')::int AS first_year`).
			Joins("CROSS JOIN (SELECT transaction_timestamp() AT TIME ZONE 'Asia/Shanghai' AS local_today) AS clock").
			Where("s.id = ?", id).
			Scan(&calendar).Error; err != nil {
			return err
		}
		out.Today, out.FirstYear, out.Year = calendar.Today, calendar.FirstYear, calendar.Year
		if year != 0 {
			out.Year = year
		}
		return tx.Table("ai.credit_activity").
			Select("to_char(created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day, sum(spent_delta)::text AS credits").
			Where("scope_id = ? AND kind = ? AND spent_delta > 0", id, "settle").
			Where("created_at >= make_timestamptz(?, 1, 1, 0, 0, 0, 'Asia/Shanghai')", out.Year).
			Where("created_at < make_timestamptz(?, 1, 1, 0, 0, 0, 'Asia/Shanghai') AND created_at <= transaction_timestamp()", out.Year+1).
			Group("day").
			Order("day ASC").
			Scan(&out.Days).Error
	})
	if err == nil && !fromCache && r.HeatmapCache != nil && scopeID != uuid.Nil {
		_ = r.HeatmapCache.PutPersonalActivity(ctx, scopeID, year, out)
	}
	return out, err
}
