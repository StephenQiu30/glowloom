package aigateway_test

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestCreditFlowSeparatesBalancesReceiptsAndReleasedHold(t *testing.T) {
	db, store, model, actor := fixture(t, 100)
	ctx := t.Context()
	entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	runtime := &aigateway.Runtime{DB: db}
	terms := pg.CreditGrantTerms{ScopeID: actor.ScopeID, Credits: 12, Reason: "积分流转测试"}
	firstPreview, err := store.PreviewCreditGrant(ctx, terms)
	require.NoError(t, err)
	require.Nil(t, firstPreview.Previous)
	beforeRetry, err := store.PreviewCreditGrant(ctx, terms)
	require.NoError(t, err)
	require.Equal(t, firstPreview.Key, beforeRetry.Key)
	in := domain.CreditGrantInput{ScopeID: terms.ScopeID, Credits: terms.Credits, Reason: terms.Reason, Key: firstPreview.Key}
	order, err := store.SubmitCreditGrant(ctx, in)
	require.NoError(t, err)
	recovered, err := store.PreviewCreditGrant(ctx, terms)
	require.NoError(t, err)
	require.NotNil(t, recovered.Previous)
	require.Equal(t, order.EventID, recovered.Previous.EventID)
	require.NotEqual(t, in.Key, recovered.Key)
	duplicate, err := store.SubmitCreditGrant(ctx, in)
	require.NoError(t, err)
	require.Equal(t, order.ID, duplicate.ID)
	c := call(t, model, actor)
	dispatch, err := store.Admit(ctx, c)
	require.NoError(t, err)
	limited, err := store.CreditFlow(ctx, 7, &actor.ScopeID)
	require.NoError(t, err)
	require.False(t, limited.Finance)
	require.Empty(t, limited.Available)
	require.Equal(t, "12", limited.Days[6].Promotional)
	_, err = store.CreditMovements(ctx, pg.MovementFilter{Days: 7, Limit: 1, Scope: &actor.ScopeID})
	require.ErrorIs(t, err, domain.ErrForbidden)
	accountFilter := pg.CreditAccountFilter{Search: actor.ID.String(), Days: 7, Page: 1, Limit: 20}
	accounts, err := store.CreditAccounts(ctx, accountFilter)
	require.NoError(t, err)
	require.True(t, accounts.PlatformWide)
	require.EqualValues(t, 1, accounts.Total)
	require.Len(t, accounts.Items, 1)
	require.Equal(t, actor.ID, accounts.Items[0].UserID)
	require.Equal(t, &actor.ScopeID, accounts.Items[0].ScopeID)
	require.NotEqual(t, "0", accounts.Items[0].Held)
	accountMovement := pg.MovementFilter{Days: 7, Scope: &actor.ScopeID, Kind: "promotional", Limit: 1}
	entries, err := store.CreditAccountMovements(ctx, accountMovement)
	require.NoError(t, err)
	require.Len(t, entries.Items, 1)
	require.Equal(t, order.EventID, &entries.Items[0].ID)
	_, err = store.CreditAccountMovements(ctx, pg.MovementFilter{Days: 7, Limit: 20})
	require.ErrorIs(t, err, domain.ErrInvalid)
	require.NoError(t, db.Exec("INSERT INTO data_center.grant_scope(actor_id,scope_id,finance) VALUES (?,?,true)", actor.ID, actor.ScopeID).Error)
	limited, err = store.CreditFlow(ctx, 7, nil)
	require.NoError(t, err)
	require.False(t, limited.Finance)
	report, err := store.CreditFlow(ctx, 7, &actor.ScopeID)
	require.NoError(t, err)
	require.True(t, report.Finance)
	require.Len(t, report.Days, 7)
	require.Equal(t, "12", report.Days[6].Promotional)
	require.Equal(t, "100", report.Days[6].Other)
	require.EqualValues(t, dispatch.Record.Held, c.Limit)
	require.Equal(t, report.Held, report.Days[6].Frozen)
	require.NotEqual(t, "0", report.Held)
	pending, err := runtime.Wallet(ctx, actor, nil, 20)
	require.NoError(t, err)
	require.Equal(t, report.Held, pending.HeldCredits)
	require.NotNil(t, pending.Entries[0].RequestCharge)
	require.Equal(t, report.Held, pending.Entries[0].RequestCharge.Held)
	require.Equal(t, "0", pending.Entries[0].RequestCharge.Charged)
	usage := domain.Usage{Input: 100, Output: 20, CacheRead: 20}
	cost, err := dispatch.Route.Purchase.Cost(usage)
	require.NoError(t, err)
	require.NoError(t, store.SaveReceipt(ctx, c.ID, dispatch.Attempt, domain.Receipt{Body: []byte(`{"choices":[]}`), Usage: usage, PurchaseMicros: cost}))
	settled, err := store.Settle(ctx, c.ID)
	require.NoError(t, err)
	require.EqualValues(t, 1, settled.Charged)
	balance, err := runtime.Wallet(ctx, actor, nil, 20)
	require.NoError(t, err)
	require.Equal(t, "111", balance.GeneralCredits)
	require.Equal(t, "0", balance.HeldCredits)
	var settledMovements int
	for _, movement := range balance.Entries {
		if movement.OperationID == nil || *movement.OperationID != c.ID {
			continue
		}
		settledMovements++
		require.NotNil(t, movement.RequestCharge)
		require.Equal(t, pending.HeldCredits, movement.RequestCharge.Reserved)
		require.Equal(t, "settled", movement.RequestCharge.State)
		require.Equal(t, "0", movement.RequestCharge.Held)
		require.Equal(t, "1", movement.RequestCharge.Charged)
	}
	require.GreaterOrEqual(t, settledMovements, 2)
	report, err = store.CreditFlow(ctx, 7, &actor.ScopeID)
	require.NoError(t, err)
	require.Equal(t, "111", report.Available)
	require.Equal(t, "0", report.Held)
	require.Equal(t, "1", report.Days[6].Spent)
	require.Equal(t, "0", report.Purchased)
	accounts, err = store.CreditAccounts(ctx, accountFilter)
	require.NoError(t, err)
	require.Equal(t, "111", accounts.Items[0].Available)
	require.Equal(t, "0", accounts.Items[0].Held)
	require.Equal(t, "1", accounts.Items[0].Spent)

	zeroUser, zeroScope := uuid.New(), uuid.New()
	noScopeUser := uuid.New()
	search := "accounts-" + uuid.NewString()
	for _, id := range []uuid.UUID{zeroUser, noScopeUser} {
		require.NoError(t, db.Exec(`INSERT INTO identity."user"(id,org_id,login_name,display_name,role,password_hash) VALUES(?,?,?,?,'producer','synthetic')`, id, actor.OrgID, id.String(), search).Error)
	}
	require.NoError(t, db.Exec(`INSERT INTO workspace.creation_scope(id,kind,owner_user_id,physical_scope_id) VALUES(?,'personal',?,?)`, zeroScope, zeroUser, actor.OrgID).Error)
	accountFilter.Search, accountFilter.Limit = search, 1
	accounts, err = store.CreditAccounts(ctx, accountFilter)
	require.NoError(t, err)
	require.True(t, accounts.PlatformWide)
	require.EqualValues(t, 2, accounts.Total)
	require.Len(t, accounts.Items, 1)
	require.Equal(t, noScopeUser, accounts.Items[0].UserID)
	require.Nil(t, accounts.Items[0].ScopeID)
	accountFilter.Page = 2
	accounts, err = store.CreditAccounts(ctx, accountFilter)
	require.NoError(t, err)
	require.Len(t, accounts.Items, 1)
	require.Equal(t, zeroUser, accounts.Items[0].UserID)
	require.Equal(t, &zeroScope, accounts.Items[0].ScopeID)
	require.Equal(t, "0", accounts.Items[0].Available)
	require.Equal(t, "0", accounts.Items[0].Held)
	require.Equal(t, "0", accounts.Items[0].Spent)
	require.NoError(t, db.Exec("INSERT INTO data_center.grant_scope(actor_id,finance) VALUES (?,true)", actor.ID).Error)
	beforePurchase := report.AsOf
	lotID := uuid.New()
	require.NoError(t, db.Exec("SELECT billing.ensure_wallet_account(?)", actor.ScopeID).Error)
	require.NoError(t, db.Exec("INSERT INTO billing.wallet_lot(id,scope_id,source_kind,source_id,issued_micros,available_micros,reason) VALUES(?,?,'paid',?,125000,125000,'测试购买批次')", lotID, actor.ScopeID, uuid.New()).Error)
	require.NoError(t, db.Exec("INSERT INTO billing.wallet_entry(id,scope_id,lot_id,kind,amount_micros,created_at) VALUES(?,?,?,'issue',125000,transaction_timestamp())", uuid.New(), actor.ScopeID, lotID).Error)
	report, err = store.CreditFlow(ctx, 7, &actor.ScopeID)
	require.NoError(t, err)
	require.Equal(t, "1.25", report.Purchased)
	require.Equal(t, "1.25", report.Days[6].Purchased)
	old, err := store.CreditMovements(ctx, pg.MovementFilter{AsOf: beforePurchase, Days: 7, Scope: &actor.ScopeID, Kind: "purchase", Limit: 20})
	require.NoError(t, err)
	require.Empty(t, old.Items)
	require.EqualValues(t, 1, report.PurchaseEntries)
	require.Equal(t, "111", report.Available)
	paid, err := store.CreditMovements(ctx, pg.MovementFilter{Days: 7, Scope: &actor.ScopeID, Kind: "purchase", Limit: 1})
	require.NoError(t, err)
	require.Len(t, paid.Items, 1)
	require.Equal(t, "1.25", paid.Items[0].Amount)
	require.Equal(t, &lotID, paid.Items[0].LotID)

	entries, err = store.CreditMovements(ctx, accountMovement)
	require.NoError(t, err)
	require.Len(t, entries.Items, 1)
	require.Equal(t, order.EventID, &entries.Items[0].ID)
	require.Equal(t, order.ID, *entries.Items[0].OrderID)
	require.Equal(t, "12", entries.Items[0].Amount)
	first, err := store.CreditMovements(ctx, pg.MovementFilter{Days: 7, Scope: &actor.ScopeID, Limit: 2})
	require.NoError(t, err)
	require.NotEmpty(t, first.Next)
	second, err := store.CreditMovements(ctx, pg.MovementFilter{Days: 7, Scope: &actor.ScopeID, Limit: 2, Cursor: first.Next})
	require.NoError(t, err)
	require.Len(t, second.Items, 2)
	require.NotEqual(t, first.Items[1].ID, second.Items[0].ID)
	team, teamScope, teamLot := uuid.New(), uuid.New(), uuid.New()
	require.NoError(t, db.Exec("INSERT INTO workspace.team(id,name,created_by) VALUES(?,'Credit team',?)", team, actor.ID).Error)
	require.NoError(t, db.Exec("INSERT INTO workspace.creation_scope(id,kind,team_id,physical_scope_id) VALUES(?,'team',?,?)", teamScope, team, actor.OrgID).Error)
	require.NoError(t, db.Exec("SELECT billing.ensure_wallet_account(?)", teamScope).Error)
	require.NoError(t, db.Exec("INSERT INTO billing.wallet_lot(id,scope_id,source_kind,source_id,issued_micros,available_micros,reason) VALUES(?,?,'paid',?,125000,125000,'团队测试购买')", teamLot, teamScope, uuid.New()).Error)
	require.NoError(t, db.Exec("INSERT INTO billing.wallet_entry(id,scope_id,lot_id,kind,amount_micros,created_at) VALUES(?,?,?,'issue',125000,transaction_timestamp())", uuid.New(), teamScope, teamLot).Error)
	teamMovement := pg.MovementFilter{Days: 7, Scope: &teamScope, Kind: "purchase", Limit: 1}
	entries, err = store.CreditMovements(ctx, teamMovement)
	require.NoError(t, err)
	require.Len(t, entries.Items, 1)
	entries, err = store.CreditAccountMovements(ctx, teamMovement)
	require.NoError(t, err)
	require.Empty(t, entries.Items)

	found, err := store.CreditOrders(ctx, "issued", order.ID.String(), 1, 20)
	require.NoError(t, err)
	require.EqualValues(t, 1, found.Total)
	require.Equal(t, order.ID, found.Items[0].ID)
	require.Equal(t, []pg.CreditOrderCount{{State: "issued", Count: 1}}, found.States)
	_, err = store.CreditMovements(ctx, pg.MovementFilter{Days: 7, Limit: 20, Cursor: "bad"})
	require.ErrorIs(t, err, domain.ErrInvalid)

	heatmap, err := store.CreditHeatmap(ctx, 0, &actor.ScopeID)
	require.NoError(t, err)
	require.True(t, heatmap.Finance)
	require.Equal(t, "1", heatmap.TotalSpent)
	require.Equal(t, "1.25", heatmap.TotalPurchased)
	require.Equal(t, 1, heatmap.ActiveDays)
	require.Equal(t, int64(1), heatmap.TotalEvents)
	require.Equal(t, heatmap.Today, heatmap.PeakDay)
	require.Equal(t, "1", heatmap.PeakDaySpent)
	require.NotEmpty(t, heatmap.HourlyMatrix)
	require.Equal(t, "1", heatmap.HourlyMatrix[0].Spent)
	precisionLot := uuid.New()
	require.NoError(t, db.Exec("INSERT INTO billing.wallet_lot(id,scope_id,source_kind,source_id,issued_micros,available_micros,reason) VALUES(?,?,'paid',?,1,1,'充值精度测试')", precisionLot, actor.ScopeID, uuid.New()).Error)
	require.NoError(t, db.Exec("INSERT INTO billing.wallet_entry(id,scope_id,lot_id,kind,amount_micros,created_at) VALUES(?,?,?,'issue',1,transaction_timestamp())", uuid.New(), actor.ScopeID, precisionLot).Error)
	heatmap, err = store.CreditHeatmap(ctx, 0, &actor.ScopeID)
	require.NoError(t, err)
	require.Equal(t, "1.25001", heatmap.TotalPurchased)
	require.Equal(t, "1.25001", heatmap.Days[len(heatmap.Days)-1].Purchased)
	_, err = store.CreditHeatmap(ctx, 1999, &actor.ScopeID)
	require.ErrorIs(t, err, domain.ErrInvalid)

	require.NoError(t, db.Exec(`UPDATE identity."user" SET platform_role='creator' WHERE id=?`, actor.ID).Error)
	_, err = store.CreditFlow(ctx, 30, nil)
	require.ErrorIs(t, err, domain.ErrForbidden)
	_, err = store.CreditAccounts(ctx, accountFilter)
	require.ErrorIs(t, err, domain.ErrForbidden)
	_, err = store.CreditAccountMovements(ctx, accountMovement)
	require.ErrorIs(t, err, domain.ErrForbidden)
	_, err = store.CreditHeatmap(ctx, 0, nil)
	require.ErrorIs(t, err, domain.ErrForbidden)
	_, err = store.CreditMovements(ctx, pg.MovementFilter{Days: 30, Limit: 20})
	require.ErrorIs(t, err, domain.ErrForbidden)
	_, err = store.CreditOrders(ctx, "", "", 1, 20)
	require.ErrorIs(t, err, domain.ErrForbidden)
}

func TestCreditListsRetryConcurrentSessionActivity(t *testing.T) {
	db, _, _, actor := fixture(t, 0)
	entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	ctx := t.Context()

	checkSessionSnapshotReads(t, db, actor, []sessionSnapshotRead{
		{"orders", func(store *pg.Store) error {
			_, err := store.CreditOrders(ctx, "", actor.ScopeID.String(), 1, 20)
			return err
		}},
		{"accounts", func(store *pg.Store) error {
			_, err := store.CreditAccounts(ctx, pg.CreditAccountFilter{Search: actor.ID.String(), Days: 7, Page: 1, Limit: 20})
			return err
		}},
	})
}

type sessionSnapshotRead struct {
	name string
	read func(*pg.Store) error
}

// Commit activity between acquiring the snapshot and locking the session.
// Each read must reauthorize in a new transaction and still reject revocation.
func checkSessionSnapshotReads(t *testing.T, db *gorm.DB, actor identity.Principal, reads []sessionSnapshotRead) {
	t.Helper()
	for _, tc := range reads {
		t.Run(tc.name, func(t *testing.T) {
			attempts := 0
			store := pg.New(db, actor, func(ctx context.Context, tx *gorm.DB, principal identity.Principal, scope, project uuid.UUID, admin bool) error {
				attempts++
				if attempts == 1 {
					var sessionID uuid.UUID
					require.NoError(t, tx.Raw("SELECT id FROM identity.user_session WHERE id=?", principal.SessionID).Row().Scan(&sessionID))
					require.NoError(t, db.WithContext(ctx).Exec("UPDATE identity.user_session SET last_active_at=clock_timestamp() WHERE id=?", sessionID).Error)
				}
				err := aigateway.Authority(ctx, tx, principal, scope, project, admin)
				if attempts == 1 {
					var conflict *pgconn.PgError
					require.ErrorAs(t, err, &conflict)
					require.Equal(t, "40001", conflict.Code)
				}
				return err
			})
			require.NoError(t, tc.read(store))
			require.Equal(t, 2, attempts)
		})
	}
	require.NoError(t, db.Exec("UPDATE identity.user_session SET revoked_at=clock_timestamp() WHERE id=?", actor.SessionID).Error)
	for _, tc := range reads {
		require.ErrorIs(t, tc.read((&aigateway.Runtime{DB: db}).Store(actor)), domain.ErrForbidden)
	}
}
