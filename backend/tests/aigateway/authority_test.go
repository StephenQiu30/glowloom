package aigateway_test

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"testing"
	"time"

	"gorm.io/gorm"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"

	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestProductionSessionScopeAndPlatformRevocationBeforeMoney(t *testing.T) {
	db, _, m, a := fixture(t)
	now := time.Now().UTC()
	digest := sha256.Sum256(a.SessionID[:])
	require.NoError(t, db.Exec(`UPDATE identity."user" SET email_key=?,email_verified_at=?,session_epoch=1,platform_epoch=1 WHERE id=?`, a.ID.String()+"@fixture.invalid", now, a.ID).Error)
	require.NoError(t, db.Exec(`INSERT INTO identity.user_session(id,account_id,token_hash,credential_revision,created_at,last_active_at,absolute_expires_at,persistent) VALUES(?,?,?,1,?,?,?,false)`, a.SessionID, a.ID, digest[:], now, now, now.Add(time.Hour)).Error)
	store := pg.New(db, a, aigateway.Authority)
	_, err := store.Wallet(t.Context(), a.ScopeID)
	require.NoError(t, err)
	require.NoError(t, store.Grant(t.Context(), a.ScopeID, "production-session", 10))
	accountFilter := pg.CreditAccountFilter{Search: a.ID.String(), Days: 7, Page: 1, Limit: 20}
	accounts, err := store.CreditAccounts(t.Context(), accountFilter)
	require.NoError(t, err)
	require.True(t, accounts.PlatformWide)
	require.Len(t, accounts.Items, 1)
	require.Equal(t, a.ID, accounts.Items[0].UserID)
	movementFilter := pg.MovementFilter{Days: 7, Scope: &a.ScopeID, Limit: 20}
	movements, err := store.CreditAccountMovements(t.Context(), movementFilter)
	require.NoError(t, err)
	require.NotEmpty(t, movements.Items)
	_, _, _, outsider := fixture(t)
	other := outsider.ScopeID
	_, err = store.Wallet(t.Context(), other)
	require.Error(t, err)
	c := call(t, m, a)
	require.NoError(t, db.Exec(`UPDATE identity.user_session SET revoked_at=clock_timestamp() WHERE id=?`, a.SessionID).Error)
	_, err = store.Admit(t.Context(), c)
	require.ErrorIs(t, err, domain.ErrForbidden)
	require.Error(t, store.Grant(t.Context(), a.ScopeID, "revoked", 10))
	var n int64
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.request WHERE id=?", c.ID).Scan(&n).Error)
	require.Zero(t, n)
	require.NoError(t, db.Exec(`UPDATE identity.user_session SET revoked_at=NULL WHERE id=?`, a.SessionID).Error)
	require.NoError(t, db.Exec(`UPDATE identity."user" SET platform_epoch=platform_epoch+1 WHERE id=?`, a.ID).Error)
	require.Error(t, store.PublishModel(t.Context(), nativeModel("chat")))
	_, err = store.CreditAccounts(t.Context(), accountFilter)
	require.ErrorIs(t, err, domain.ErrForbidden)
	_, err = store.CreditAccountMovements(t.Context(), movementFilter)
	require.ErrorIs(t, err, domain.ErrForbidden)
}

// historicalSettlement gives every prior purchase its own immutable request,
// hold and pair of events. A request can only settle once.
func historicalSettlement(t *testing.T, db *gorm.DB, m domain.Model, a identity.Principal, at time.Time, spent int) {
	t.Helper()
	id := uuid.New()
	hash := domain.Digest(id[:])
	raw, err := json.Marshal(m)
	require.NoError(t, err)
	started := at.Add(-time.Microsecond)
	require.NoError(t, db.Exec(`INSERT INTO ai.request(id,scope_id,actor_id,origin,idempotency_key,input_hash,model_id,contract,stream,deadline,state,created_at,updated_at)
        VALUES(?,?,?,'test',?,?,?,?::jsonb,false,?,'settled',?,?)`, id, a.ScopeID, a.ID, id.String(), hash, m.ID, string(raw), at, started, at).Error)
	require.NoError(t, db.Exec("INSERT INTO ai.hold(request_id,amount,charged,closed) VALUES(?,?,?,true)", id, spent, spent).Error)
	require.NoError(t, db.Exec(`INSERT INTO ai.money_event(id,scope_id,actor_id,request_id,event_key,kind,available_delta,held_delta,spent_delta,source_hash,created_at)
        VALUES(?,?,?,?,?,'freeze',?,?,0,?,?),(?,?,?,?,?,'settle',0,?,?,?,?)`,
		uuid.New(), a.ScopeID, a.ID, id, "freeze/"+id.String(), -spent, spent, hash, started,
		uuid.New(), a.ScopeID, a.ID, id, "settle/"+id.String(), -spent, spent, hash, at).Error)
}

func TestBusinessDatabaseRoleCanRunOneAuthorizedMoneyLifecycle(t *testing.T) {
	db, _, m, a := fixture(t)
	p := entrypointProject(t, db, a)
	entrypointSession(t, db, a)
	require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SET LOCAL ROLE glowloom_app").Error; err != nil {
			return err
		}
		store := pg.New(tx, a, aigateway.Authority)
		c := call(t, m, a)
		c.Project = p
		prepared, err := application.Prepare(m, c.Actor, c.Scope, c.Project, c.Run, c.Key, c.Origin, c.Raw)
		require.NoError(t, err)
		prepared.ID = c.ID
		dispatch, err := store.Admit(t.Context(), prepared)
		require.NoError(t, err)
		require.True(t, dispatch.Send)
		var lockedProject uuid.UUID
		require.ErrorContains(t, db.Raw("SELECT id FROM workspace.project WHERE id=? FOR NO KEY UPDATE NOWAIT", p).Row().Scan(&lockedProject), "55P03")
		usage := domain.Usage{Input: 1, Output: 1}
		cost, err := dispatch.Route.Purchase.Cost(usage)
		require.NoError(t, err)
		err = store.SaveReceipt(t.Context(), prepared.ID, dispatch.Attempt, domain.Receipt{Body: json.RawMessage(`{"choices":[]}`), Usage: usage, PurchaseMicros: cost})
		require.NoError(t, err)
		settled, err := store.Settle(t.Context(), prepared.ID)
		require.NoError(t, err)
		require.EqualValues(t, 1, settled.Charged)
		return nil
	}))
	runtime := &aigateway.Runtime{DB: db}
	activity, err := runtime.PersonalCreditActivity(t.Context(), a, 0)
	require.NoError(t, err)
	require.Len(t, activity.Days, 1)
	require.Equal(t, activity.Today, activity.Days[0].Day)
	require.Equal(t, "1", activity.Days[0].Credits)
	midnight := time.Date(2024, time.February, 28, 16, 0, 0, 0, time.UTC)
	historicalSettlement(t, db, m, a, midnight.Add(-time.Second), 4)
	historicalSettlement(t, db, m, a, midnight, 7)
	history, err := runtime.PersonalCreditActivity(t.Context(), a, 2024)
	require.NoError(t, err)
	require.Len(t, history.Days, 2)
	require.Equal(t, "2024-02-28", history.Days[0].Day)
	require.Equal(t, "4", history.Days[0].Credits)
	require.Equal(t, "2024-02-29", history.Days[1].Day)
	require.Equal(t, "7", history.Days[1].Credits)
}

func TestTeamLedgerHistoryRequiresCurrentTeamAdministration(t *testing.T) {
	db, _, m, a := fixture(t)
	_, _, _, member := fixture(t)
	entrypointProject(t, db, a)
	entrypointSession(t, db, a)
	entrypointProject(t, db, member)
	entrypointSession(t, db, member)
	runtime := &aigateway.Runtime{DB: db}
	personal, err := runtime.Wallet(t.Context(), a, nil, 20)
	require.NoError(t, err)
	require.Equal(t, "personal", personal.Payer)
	require.Equal(t, "0", personal.RedeemedToday)
	team, sid := uuid.New(), uuid.New()
	require.NoError(t, db.Exec("INSERT INTO workspace.team(id,name,created_by) VALUES(?,'Ledger team',?)", team, a.ID).Error)
	require.NoError(t, db.Exec("INSERT INTO workspace.creation_scope(id,kind,team_id,physical_scope_id) VALUES(?,'team',?,?)", sid, team, a.OrgID).Error)
	for _, entry := range []struct {
		ID   uuid.UUID
		Role string
	}{{a.ID, "team_admin"}, {member.ID, "member"}} {
		require.NoError(t, db.Exec("INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,?,'active',clock_timestamp(),'created')", team, entry.ID, entry.Role).Error)
	}
	a.ScopeID = sid
	member.ScopeID = sid
	member.OrgID = a.OrgID
	adminStore := pg.New(db, a, aigateway.Authority)
	require.NoError(t, adminStore.Grant(t.Context(), sid, "team-fund", 100))
	memberStore := pg.New(db, member, aigateway.Authority)
	provider := providerFunc(func(_ context.Context, d application.Dispatch, _ func(json.RawMessage) error) (domain.Receipt, error) {
		usage := domain.Usage{Input: 1, Output: 1}
		cost, err := d.Route.Purchase.Cost(usage)
		require.NoError(t, err)
		return domain.Receipt{Body: json.RawMessage(`{"choices":[]}`), Usage: usage, PurchaseMicros: cost}, nil
	})
	for _, entry := range []struct {
		Store *pg.Store
		Actor identity.Principal
	}{{adminStore, a}, {memberStore, member}} {
		_, err := application.New(entry.Store, provider).Execute(t.Context(), call(t, m, entry.Actor), nil)
		require.NoError(t, err)
	}
	bills, err := memberStore.Bills(t.Context(), sid)
	require.NoError(t, err)
	require.Len(t, bills, 1)
	bills, err = adminStore.Bills(t.Context(), sid)
	require.NoError(t, err)
	require.Len(t, bills, 2)
	// Historical settlements stay in the ledger and fall outside today's spend.
	var previousDay time.Time
	require.NoError(t, db.Raw(`SELECT date_trunc('day',transaction_timestamp(),'Asia/Shanghai') - interval '1 microsecond'`).Row().Scan(&previousDay))
	historicalSettlement(t, db, m, a, previousDay, 7)
	wallet, err := runtime.Wallet(t.Context(), member, nil, 20)
	require.NoError(t, err)
	require.False(t, wallet.HistoryAvailable)
	require.Empty(t, wallet.Entries)
	require.Equal(t, "98", wallet.GeneralCredits)
	require.Equal(t, "team", wallet.Payer)
	require.Equal(t, "1", wallet.RedeemedToday, "ordinary members only see their own spend")
	activity, err := runtime.PersonalCreditActivity(t.Context(), a, 0)
	require.NoError(t, err)
	require.Empty(t, activity.Days, "team spending must not enter the personal calendar")
	adminWallet, err := runtime.Wallet(t.Context(), a, nil, 20)
	require.NoError(t, err)
	require.True(t, adminWallet.HistoryAvailable)
	require.NotEmpty(t, adminWallet.Entries)
	previousPage, err := runtime.Wallet(t.Context(), a, &adminWallet.Entries[len(adminWallet.Entries)-1].ID, 20)
	require.NoError(t, err)
	require.Empty(t, previousPage.Entries)
	require.Equal(t, "2", previousPage.RedeemedToday)
	require.NoError(t, db.Exec("UPDATE workspace.team_member SET role='member' WHERE team_id=? AND user_id=?", team, a.ID).Error)
	wallet, err = runtime.Wallet(t.Context(), a, nil, 20)
	require.NoError(t, err)
	require.False(t, wallet.HistoryAvailable)
	require.Empty(t, wallet.Entries)
}

// A request holding the settings lock must still be able to lock the account
// while the activity reader waits. Taking the account first creates a cycle.
func TestPersonalCreditActivityLocksSessionBeforePersonalScope(t *testing.T) {
	db, _, actor := accountFixture(t)
	entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	done := make(chan error, 1)
	reader := make(chan int, 1)
	lockErr := db.WithContext(ctx).Transaction(func(held *gorm.DB) error {
		if err := held.Exec("SELECT singleton FROM identity.platform_settings WHERE singleton FOR UPDATE").Error; err != nil {
			return err
		}
		go func() {
			done <- db.WithContext(ctx).Connection(func(conn *gorm.DB) error {
				var pid int
				if err := conn.Raw("SELECT pg_backend_pid()").Row().Scan(&pid); err != nil {
					return err
				}
				reader <- pid
				_, err := (&aigateway.Runtime{DB: conn}).PersonalCreditActivity(ctx, actor, 0)
				return err
			})
		}()
		var pid int
		select {
		case pid = <-reader:
		case err := <-done:
			t.Fatalf("start activity reader: %v", err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
		require.Eventually(t, func() bool {
			var waiting bool
			return held.Raw("SELECT pg_backend_pid() = ANY(pg_blocking_pids(?))", pid).Row().Scan(&waiting) == nil && waiting
		}, 5*time.Second, 10*time.Millisecond)
		return held.Exec(`SELECT id FROM identity."user" WHERE id=? FOR UPDATE NOWAIT`, actor.ID).Error
	})
	require.NoError(t, lockErr)
	require.NoError(t, <-done)

	actor.SessionID = uuid.New()
	_, err := (&aigateway.Runtime{DB: db}).PersonalCreditActivity(ctx, actor, 0)
	require.ErrorIs(t, err, identity.ErrSessionInvalid)
}
