package aigateway_test

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/credentialproof"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type sharedTeam struct {
	db                           *gorm.DB
	team                         uuid.UUID
	owner, admin, member, viewer identity.Principal
	teams                        *workspace.Teams
	model                        domain.Model
}

func sharedFixture(t *testing.T, initial int64) sharedTeam {
	t.Helper()
	db, _, m, owner := fixture(t)
	_, _, _, admin := fixture(t)
	_, _, _, member := fixture(t)
	_, _, _, viewer := fixture(t)
	team, scope := uuid.New(), uuid.New()
	require.NoError(t, db.Exec("INSERT INTO workspace.team(id,name,created_by) VALUES(?,'Shared account',?)", team, owner.ID).Error)
	require.NoError(t, db.Exec("INSERT INTO workspace.creation_scope(id,kind,team_id,physical_scope_id) VALUES(?,'team',?,?)", scope, team, owner.OrgID).Error)
	for actor, role := range map[*identity.Principal]string{&owner: "team_owner", &admin: "team_admin", &member: "member", &viewer: "viewer"} {
		entrypointProject(t, db, *actor)
		entrypointSession(t, db, *actor)
		require.NoError(t, db.Exec("INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,?,'active',clock_timestamp(),'created')", team, actor.ID, role).Error)
		actor.ScopeID, actor.OrgID = scope, owner.OrgID
	}
	if initial > 0 {
		require.NoError(t, pg.New(db, owner, aigateway.Authority).Grant(t.Context(), scope, "shared-team", initial))
	}
	protector, err := credentialproof.New("test-only", []byte(strings.Repeat("h", 32)), []byte(strings.Repeat("e", 32)))
	require.NoError(t, err)
	store := pgworkspace.NewTeamStore(db, func(tx *gorm.DB) workspace.TeamActorAccess { return pgidentity.NewTeamActorStore(tx, protector) }).
		WithCredits(func(tx *gorm.DB) workspace.TeamCreditBook { return pg.NewTeamCreditBook(tx) })
	return sharedTeam{db, team, owner, admin, member, viewer, workspace.NewTeams(store, time.Now), m}
}

func creditChange(a identity.Principal, revision int64, action string, amount ...int64) billing.CreditChange {
	c := billing.CreditChange{CommandID: uuid.New(), ActorID: a.ID, Revision: revision, MemberRevision: 1, Action: action, Reason: "Team credit review"}
	if len(amount) > 0 {
		c.Amount = &amount[0]
	}
	return c
}

func TestFrozenTeamWalletHidesManagerLedgerUntilRecovery(t *testing.T) {
	f := sharedFixture(t, 1000)
	ctx := t.Context()
	runtime := &aigateway.Runtime{DB: f.db}
	for _, blocked := range []bool{true, false} {
		require.NoError(t, f.db.Exec("UPDATE workspace.team SET governance_blocked=?,auth_epoch=auth_epoch+1,revision=revision+1 WHERE id=?", blocked, f.team).Error)
		wallet, err := runtime.Wallet(ctx, f.admin, nil, 20)
		require.NoError(t, err)
		require.Equal(t, !blocked, wallet.HistoryAvailable)
		require.NotNil(t, wallet.Member)
		if blocked {
			require.Empty(t, wallet.Entries)
			require.Equal(t, "0", wallet.GeneralCredits)
			require.Equal(t, "0", wallet.Member.Available)
			_, _, err = f.teams.TeamCredits(ctx, f.admin, f.team, billing.TeamCreditFilter{})
			require.ErrorIs(t, err, workspace.ErrTeamForbidden)
		} else {
			require.Len(t, wallet.Entries, 1)
			require.Equal(t, "1000", wallet.GeneralCredits)
			require.Equal(t, "1000", wallet.Member.Available)
		}
	}
}

func TestCreditManagementOwnershipAndIdempotency(t *testing.T) {
	f := sharedFixture(t, 1000)
	ctx := t.Context()
	change := func(actor identity.Principal, c billing.CreditChange) error {
		return f.teams.ChangeCredit(ctx, actor, f.team, c)
	}
	walletVersion := func() int64 {
		var version int64
		require.NoError(t, f.db.Raw("SELECT version FROM ai.account WHERE scope_id=?", f.member.ScopeID).Scan(&version).Error)
		return version
	}
	startVersion := walletVersion()
	for _, pair := range [][2]identity.Principal{{f.admin, f.owner}, {f.admin, f.admin}, {f.owner, f.owner}, {f.member, f.admin}, {f.owner, f.viewer}} {
		require.ErrorIs(t, change(pair[0], creditChange(pair[1], 0, "set", 20)), workspace.ErrTeamForbidden)
	}
	require.NoError(t, change(f.owner, creditChange(f.admin, 0, "set", 800)))
	require.NoError(t, change(f.admin, creditChange(f.member, 0, "set", 800)))
	add := creditChange(f.member, 1, "add", 100)
	require.NoError(t, change(f.admin, add))
	require.NoError(t, change(f.admin, add))
	require.ErrorIs(t, change(f.owner, creditChange(f.member, 1, "set", 5)), workspace.ErrTeamRevisionConflict)
	add.Reason = "Changed request"
	require.ErrorIs(t, change(f.admin, add), workspace.ErrTeamRevisionConflict)
	require.Equal(t, startVersion+3, walletVersion())
	var revisions int64
	require.NoError(t, f.db.Raw(`SELECT count(DISTINCT payload->>'version') FROM infra.outbox
		WHERE topic='glowloom.ai.wallet_changed' AND partition_key=? AND (payload->>'version')::bigint>?
		AND payload - ARRAY['event_id','event_type','scope_id','version','occurred_at']='{}'::jsonb`,
		f.member.ScopeID.String(), startVersion).Scan(&revisions).Error)
	require.EqualValues(t, 3, revisions)
	page, manager, err := f.teams.TeamCredits(ctx, f.owner, f.team, billing.TeamCreditFilter{})
	require.NoError(t, err)
	require.True(t, manager)
	require.EqualValues(t, 1000, page.Available)
	require.Len(t, page.Entries, 1)
	require.Len(t, page.Members, 4)
	page, manager, err = f.teams.TeamCredits(ctx, f.member, f.team, billing.TeamCreditFilter{})
	require.NoError(t, err)
	require.False(t, manager)
	require.EqualValues(t, 900, page.Available)
	require.Empty(t, page.Entries)
	require.Len(t, page.Members, 1)
	require.EqualValues(t, 2, page.Members[0].Revision)
	_, _, err = f.teams.TeamCredits(ctx, f.member, f.team, billing.TeamCreditFilter{ActorID: f.admin.ID})
	require.ErrorIs(t, err, workspace.ErrTeamForbidden)
	page, _, err = f.teams.TeamCredits(ctx, f.viewer, f.team, billing.TeamCreditFilter{})
	require.NoError(t, err)
	require.Zero(t, page.Available)
	var count int64
	require.NoError(t, f.db.Raw(`SELECT count(*) FROM identity.security_event WHERE team_id=? AND action='member.credit_add'
		AND actor_id=? AND target_user_id=? AND safe_diff->>'previous_ceiling'='800' AND safe_diff->>'ceiling'='900'`, f.team, f.admin.ID, f.member.ID).Row().Scan(&count))
	require.EqualValues(t, 1, count)
	require.NoError(t, change(f.admin, creditChange(f.member, 2, "pause")))
	require.NoError(t, change(f.admin, creditChange(f.member, 3, "resume")))
	require.NoError(t, change(f.admin, creditChange(f.member, 4, "clear")))
	require.ErrorIs(t, change(f.admin, creditChange(f.member, 5, "add", 1)), workspace.ErrInvalidTeam)
}

func TestSharedCreditConcurrencyAndOriginalSettlement(t *testing.T) {
	f := sharedFixture(t, 100)
	ctx := t.Context()
	store := pg.New(f.db, f.member, aigateway.Authority)
	viewer := pg.New(f.db, f.viewer, aigateway.Authority)
	_, err := viewer.Admit(ctx, call(t, f.model, f.viewer))
	require.ErrorIs(t, err, domain.ErrForbidden)
	first := call(t, f.model, f.member)
	require.NoError(t, f.teams.ChangeCredit(ctx, f.admin, f.team, creditChange(f.member, 0, "set", first.Limit)))
	type result struct {
		d   application.Dispatch
		err error
	}
	results := make(chan result, 8)
	for range cap(results) {
		c := call(t, f.model, f.member)
		go func() { d, err := store.Admit(ctx, c); results <- result{d, err} }()
	}
	var winner application.Dispatch
	for range cap(results) {
		r := <-results
		if r.err != nil {
			require.ErrorIs(t, r.err, domain.ErrMemberLimit)
			continue
		}
		require.False(t, winner.Send)
		winner = r.d
	}
	require.True(t, winner.Send)
	replay, err := store.Admit(ctx, winner.Call)
	require.NoError(t, err)
	require.False(t, replay.Send)
	wallet, err := (&aigateway.Runtime{DB: f.db}).Wallet(ctx, f.member, nil, 20)
	require.NoError(t, err)
	require.Equal(t, "0", wallet.GeneralCredits)
	require.Equal(t, "1", wallet.HeldCredits)
	_, err = store.ReleaseNotSent(ctx, winner, domain.ErrUnavailable)
	require.NoError(t, err)
	d, err := store.Admit(ctx, first)
	require.NoError(t, err)
	require.NoError(t, f.teams.ChangeCredit(ctx, f.admin, f.team, creditChange(f.member, 1, "pause")))
	_, err = store.Admit(ctx, call(t, f.model, f.member))
	require.ErrorIs(t, err, domain.ErrMemberPaused)
	paused, err := store.Quote(ctx, call(t, f.model, f.member))
	require.NoError(t, err)
	require.Equal(t, "member_spending_paused", paused.WalletBlock)
	require.NoError(t, f.db.Exec("UPDATE workspace.team_member SET status='removed' WHERE team_id=? AND user_id=?", f.team, f.member.ID).Error)
	u := domain.Usage{Input: 1, Output: 1}
	cost, err := d.Route.Purchase.Cost(u)
	require.NoError(t, err)
	receipt := domain.Receipt{Body: json.RawMessage(`{"choices":[{"text":"private content"}]}`), Usage: u, PurchaseMicros: cost}
	require.NoError(t, store.SaveReceipt(ctx, first.ID, d.Attempt, receipt))
	done, err := store.Settle(ctx, first.ID)
	require.NoError(t, err)
	require.EqualValues(t, 1, done.Charged)
	_, err = store.Admit(ctx, call(t, f.model, f.member))
	require.ErrorIs(t, err, domain.ErrForbidden)
	ownerStore := pg.New(f.db, f.owner, aigateway.Authority)
	foreign, err := ownerStore.Read(ctx, f.owner.ScopeID, first.ID)
	require.NoError(t, err)
	require.NotContains(t, string(foreign.Receipt.Body), "private content")
	require.NoError(t, ownerStore.Grant(ctx, f.owner.ScopeID, "recharge", 50))
	require.NoError(t, f.db.Exec("UPDATE workspace.team_member SET status='active',joined_at=clock_timestamp() WHERE team_id=? AND user_id=?", f.team, f.member.ID).Error)
	require.NoError(t, f.teams.ChangeCredit(ctx, f.admin, f.team, creditChange(f.member, 2, "resume")))
	quote, err := store.Quote(ctx, call(t, f.model, f.member))
	require.NoError(t, err)
	require.Zero(t, quote.Available)
	require.Equal(t, "member_limit_exceeded", quote.WalletBlock)
	_, err = store.Admit(ctx, call(t, f.model, f.member))
	require.ErrorIs(t, err, domain.ErrMemberLimit)
	page, _, err := f.teams.TeamCredits(ctx, f.owner, f.team, billing.TeamCreditFilter{ActorID: f.member.ID, RequestID: first.ID, Limit: 1})
	require.NoError(t, err)
	require.EqualValues(t, 149, page.Available)
	require.Zero(t, page.Held)
	require.NotNil(t, page.Next)
	require.Len(t, page.Entries, 1)
	require.EqualValues(t, 1, page.Entries[0].SpentDelta)
}

func TestTeamQuoteRechecksMemberAndOriginalPayerOnConfirmation(t *testing.T) {
	f := sharedFixture(t, 1000)
	ctx := t.Context()
	project := entrypointProject(t, f.db, f.member)
	creation := aigateway.Creation{Runtime: &aigateway.Runtime{DB: f.db, Provider: providerFunc(textProvider)}}
	change := func(revision int64, action string, amount ...int64) {
		t.Helper()
		require.NoError(t, f.teams.ChangeCredit(ctx, f.admin, f.team, creditChange(f.member, revision, action, amount...)))
	}
	change(0, "set", 7)
	quote, err := creation.Quote(ctx, f.member, project, uuid.NewString(), entrypointTextInput(f.model))
	require.NoError(t, err)
	require.NotNil(t, quote.ConfirmKey)
	require.Equal(t, int64(7)*billing.MicrosPerCredit, quote.AvailableMicros)
	require.EqualValues(t, billing.MicrosPerCredit, quote.QuoteMicros)
	confirm := func(actor identity.Principal, expected int, problem string) {
		t.Helper()
		result := controlRequest(t, creationRouter(creation, actor), project, quote.OperationID, "confirm", quote.ConfirmKey.String())
		require.Equal(t, expected, result.Code, result.Body.String())
		if problem != "" {
			require.Contains(t, result.Body.String(), `"code":"`+problem+`"`)
		}
	}
	personal := f.member
	require.NoError(t, f.db.Raw("SELECT id,physical_scope_id FROM workspace.creation_scope WHERE kind='personal' AND owner_user_id=?", personal.ID).
		Row().Scan(&personal.ScopeID, &personal.OrgID))
	confirm(personal, 403, "forbidden")
	confirm(f.admin, 403, "forbidden")
	change(1, "pause")
	confirm(f.member, 409, "member_spending_paused")
	change(2, "set", 0)
	change(3, "resume")
	confirm(f.member, 409, "member_limit_exceeded")
	check := func(scope uuid.UUID, available, held int64) {
		t.Helper()
		var balance, reserved, movements int64
		require.NoError(t, f.db.Raw(`SELECT available,held,
			(SELECT count(*) FROM ai.money_event WHERE scope_id=a.scope_id AND request_id=?)
			FROM ai.account a WHERE scope_id=?`, quote.OperationID, scope).Row().Scan(&balance, &reserved, &movements))
		require.Equal(t, available, balance)
		require.Equal(t, held, reserved)
		require.Equal(t, held, movements, "the one-credit order is held at most once")
	}
	check(f.member.ScopeID, 1000, 0)
	change(4, "add", 1)
	confirm(f.member, 200, "")
	confirm(f.member, 200, "")
	check(f.member.ScopeID, 999, 1)
	check(personal.ScopeID, 100, 0)
}

func TestSharedCreditPoolTracksHoldsAndReleases(t *testing.T) {
	f := sharedFixture(t, 1000)
	ctx := t.Context()
	require.NoError(t, f.teams.ChangeCredit(ctx, f.owner, f.team, creditChange(f.admin, 0, "set", 800)))
	require.NoError(t, f.teams.ChangeCredit(ctx, f.admin, f.team, creditChange(f.member, 0, "set", 800)))
	store := pg.New(f.db, f.member, aigateway.Authority)
	// 100 maximum output tokens reserve 600 credits. 75 delivered cost 450.
	m := f.model
	m.ID, m.Name = uuid.New(), "shared-"+uuid.NewString()
	m.Price = domain.Price{Output: 600_000_000_000, Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1"}
	publisher := pg.New(f.db, f.owner, aigateway.Authority)
	require.NoError(t, publisher.PublishModel(ctx, m))
	route := domain.Route{ID: uuid.New(), ModelID: m.ID, Supplier: uuid.New(), Credential: uuid.New(), Group: uuid.NewString(), Protocol: "chat", BaseURL: "https://8.8.8.8/v1", UpstreamModel: "fixture", Purchase: f.model.Price}
	require.NoError(t, publisher.PublishRoute(ctx, route, []byte("synthetic"), "fixture", 2, 10000))
	check := func(account, held, member, admin int64) {
		t.Helper()
		page, _, err := f.teams.TeamCredits(ctx, f.owner, f.team, billing.TeamCreditFilter{})
		require.NoError(t, err)
		require.Equal(t, account, page.Available)
		require.Equal(t, held, page.Held)
		for _, actor := range []identity.Principal{f.member, f.admin} {
			quote, err := pg.New(f.db, actor, aigateway.Authority).Quote(ctx, call(t, m, actor))
			require.NoError(t, err)
			if actor.ID == f.member.ID {
				require.Equal(t, member, quote.Available)
			} else {
				require.Equal(t, admin, quote.Available)
			}
		}
	}
	check(1000, 0, 800, 800)
	d, err := store.Admit(ctx, call(t, m, f.member))
	require.NoError(t, err)
	require.True(t, d.Send)
	check(400, 600, 200, 400)
	u := domain.Usage{Input: 1, Output: 75}
	cost, err := route.Purchase.Cost(u)
	require.NoError(t, err)
	require.NoError(t, store.SaveReceipt(ctx, d.Call.ID, d.Attempt, domain.Receipt{
		Body: json.RawMessage(`{"choices":[]}`), Usage: u, PurchaseMicros: cost,
	}))
	done, err := store.Settle(ctx, d.Call.ID)
	require.NoError(t, err)
	require.EqualValues(t, 450, done.Charged)
	require.EqualValues(t, 150, done.Released)
	check(550, 0, 350, 550)
}

// Two different members must contend on the same wallet even with independent limits.
func TestSharedBalanceRejectsSecondConcurrentMember(t *testing.T) {
	f := sharedFixture(t, 1)
	ctx := t.Context()
	type outcome struct {
		d     application.Dispatch
		store *pg.Store
		err   error
	}
	results := make(chan outcome, 2)
	start := make(chan struct{})
	for _, a := range []identity.Principal{f.admin, f.member} {
		require.NoError(t, f.teams.ChangeCredit(ctx, f.owner, f.team, creditChange(a, 0, "set", 800)))
		store := pg.New(f.db, a, aigateway.Authority)
		request := call(t, f.model, a)
		go func() {
			<-start
			d, err := store.Admit(ctx, request)
			results <- outcome{d, store, err}
		}()
	}
	close(start)
	winner, other := <-results, <-results
	if winner.err != nil {
		winner, other = other, winner
	}
	require.NoError(t, winner.err)
	require.True(t, winner.d.Send)
	require.ErrorIs(t, other.err, domain.ErrFunds)
	page, _, err := f.teams.TeamCredits(ctx, f.owner, f.team, billing.TeamCreditFilter{})
	require.NoError(t, err)
	require.Zero(t, page.Available)
	require.EqualValues(t, 1, page.Held)
	require.Len(t, page.Entries, 2)
	_, err = winner.store.ReleaseNotSent(ctx, winner.d, domain.ErrUnavailable)
	require.NoError(t, err)
	page, _, err = f.teams.TeamCredits(ctx, f.owner, f.team, billing.TeamCreditFilter{})
	require.NoError(t, err)
	require.EqualValues(t, 1, page.Available)
	require.Zero(t, page.Held)
}

func TestTeamCreditSurvivesMonthRechargeAndRoleChange(t *testing.T) {
	f := sharedFixture(t, 0)
	ctx := t.Context()
	id, scope, actor := uuid.New(), f.member.ScopeID, f.member.ID
	// Materialize prior-period facts once, without updating immutable events.
	before := time.Now().UTC().AddDate(0, -2, 0)
	contract, err := json.Marshal(f.model)
	require.NoError(t, err)
	require.NoError(t, f.db.Transaction(func(tx *gorm.DB) error {
		if e := tx.Exec("INSERT INTO ai.account(scope_id,available) VALUES(?,550)", scope).Error; e != nil {
			return e
		}
		if e := tx.Exec(`INSERT INTO ai.request(id,scope_id,actor_id,origin,idempotency_key,input_hash,model_id,contract,stream,deadline,state,created_at,updated_at)
			VALUES(?,?,?,'test','old',repeat('a',64),?,?::jsonb,false,?,'settled',?,?)`, id, scope, actor, f.model.ID, string(contract), before, before, before).Error; e != nil {
			return e
		}
		if e := tx.Exec("INSERT INTO ai.hold(request_id,amount,charged,closed) VALUES(?,450,450,true)", id).Error; e != nil {
			return e
		}
		return tx.Exec(`INSERT INTO ai.money_event(id,scope_id,actor_id,request_id,event_key,kind,available_delta,held_delta,spent_delta,source_hash,created_at) VALUES
			(gen_random_uuid(),?,?,NULL,'historical-grant','grant',1000,0,0,repeat('a',64),?),
			(gen_random_uuid(),?,?,?,'historical-freeze','freeze',-450,450,0,repeat('b',64),?),
			(gen_random_uuid(),?,?,?,'historical-settle','settle',0,-450,450,repeat('c',64),?)`,
			scope, f.owner.ID, before.Add(-time.Minute), scope, actor, id, before.Add(-time.Second), scope, actor, id, before).Error
	}))
	require.NoError(t, f.teams.ChangeCredit(ctx, f.admin, f.team, creditChange(f.member, 0, "set", 500)))
	require.NoError(t, pg.New(f.db, f.owner, aigateway.Authority).Grant(ctx, scope, "new-period", 1000))
	check := func(amount int64) {
		t.Helper()
		page, manager, err := f.teams.TeamCredits(ctx, f.member, f.team, billing.TeamCreditFilter{})
		require.NoError(t, err)
		require.False(t, manager)
		require.Equal(t, amount, page.Available)
		require.Empty(t, page.Entries)
		require.Len(t, page.Members, 1)
		require.EqualValues(t, 450, page.Members[0].Spent)
		require.Zero(t, page.Members[0].Today)
	}
	check(50)
	add := creditChange(f.member, 1, "add", 200)
	require.NoError(t, f.teams.ChangeCredit(ctx, f.admin, f.team, add))
	require.NoError(t, f.teams.ChangeCredit(ctx, f.admin, f.team, add))
	check(250)
	require.NoError(t, f.db.Exec("UPDATE identity.user_session SET reauth_at=clock_timestamp(),reauth_epoch=credential_revision WHERE id=?", f.admin.SessionID).Error)
	require.NoError(t, f.teams.ChangeRole(ctx, f.admin, f.team, actor, 1, workspace.TeamViewer, "Preview only"))
	check(0)
	require.NoError(t, f.teams.ChangeRole(ctx, f.admin, f.team, actor, 2, workspace.TeamMemberRole, "Resume editing"))
	check(250)
	// A time filter only narrows the ledger. The limits are all-time totals.
	page, _, err := f.teams.TeamCredits(ctx, f.owner, f.team, billing.TeamCreditFilter{From: time.Now().Add(-time.Hour)})
	require.NoError(t, err)
	require.Len(t, page.Entries, 1)
	require.EqualValues(t, 1550, page.Available)
}

func TestTeamAgentChecksMemberBeforeDispatchAndKeepsUnknownHold(t *testing.T) {
	f := sharedFixture(t, 1000)
	ctx := t.Context()
	store := pg.New(f.db, f.member, aigateway.Authority)
	project := entrypointProject(t, f.db, f.member)
	in := pg.AgentDispatchPlanInput{Actor: f.member.ID, Scope: f.member.ScopeID, Project: project, DispatchID: uuid.New(), IdempotencyKey: uuid.NewString(), InputHash: strings.Repeat("a", 64), ModelKey: f.model.Name, MaxOutputTokens: 100}
	require.NoError(t, f.teams.ChangeCredit(ctx, f.admin, f.team, creditChange(f.member, 0, "pause")))
	_, err := store.ResolveAgentDispatchPlan(ctx, in)
	require.ErrorIs(t, err, domain.ErrMemberPaused)
	// A free project write remains authorized.
	require.NoError(t, f.db.Transaction(func(tx *gorm.DB) error {
		return aigateway.Authority(ctx, tx, f.member, f.member.ScopeID, project, false)
	}))
	require.NoError(t, f.teams.ChangeCredit(ctx, f.admin, f.team, creditChange(f.member, 1, "resume")))
	require.NoError(t, f.teams.ChangeCredit(ctx, f.admin, f.team, creditChange(f.member, 2, "set", 0)))
	_, err = store.ResolveAgentDispatchPlan(ctx, in)
	require.ErrorIs(t, err, domain.ErrMemberLimit)
	require.NoError(t, f.teams.ChangeCredit(ctx, f.admin, f.team, creditChange(f.member, 3, "add", 1)))
	plan, err := store.ResolveAgentDispatchPlan(ctx, in)
	require.NoError(t, err)
	require.Equal(t, in.DispatchID, plan.FreezeID)
	terminal := pg.AgentDispatchSettleInput{Scope: in.Scope, FreezeID: plan.FreezeID, Status: "unknown"}
	for range 2 {
		out, err := store.SettleAgentDispatch(ctx, terminal)
		require.NoError(t, err)
		require.Equal(t, "reconciliation_required", out.SettlementStatus)
	}
	_, err = store.ResolveAgentDispatchPlan(ctx, in)
	require.ErrorIs(t, err, domain.ErrConflict)
	page, _, err := f.teams.TeamCredits(ctx, f.member, f.team, billing.TeamCreditFilter{})
	require.NoError(t, err)
	require.EqualValues(t, 1, page.Held)
	require.Zero(t, page.Available)
	require.Zero(t, page.Members[0].Spent)
	terminal.Status = "failed_pre_send"
	for range 2 {
		out, err := store.SettleAgentDispatch(ctx, terminal)
		require.NoError(t, err)
		require.Equal(t, "released", out.SettlementStatus)
	}
	page, _, err = f.teams.TeamCredits(ctx, f.owner, f.team, billing.TeamCreditFilter{ProjectID: project})
	require.NoError(t, err)
	require.Zero(t, page.Held)
	require.EqualValues(t, 1000, page.Available)
	require.Len(t, page.Entries, 2)
}
