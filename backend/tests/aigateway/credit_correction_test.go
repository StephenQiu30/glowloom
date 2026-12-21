package aigateway_test

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	gatewayhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/http"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func settleForCorrection(t *testing.T, store *pg.Store, actor identity.Principal, m domain.Model, project, run uuid.UUID) uuid.UUID {
	t.Helper()
	ctx := t.Context()
	c, err := application.Prepare(m, actor.ID, actor.ScopeID, project, run, uuid.NewString(), "test", call(t, m, actor).Raw)
	require.NoError(t, err)
	d, err := store.Admit(ctx, c)
	require.NoError(t, err)
	usage := domain.Usage{Input: 1, Output: 1}
	cost, err := d.Route.Purchase.Cost(usage)
	require.NoError(t, err)
	require.NoError(t, store.SaveReceipt(ctx, c.ID, d.Attempt, domain.Receipt{Body: json.RawMessage(`{"choices":[{"text":"secret result"}]}`), Usage: usage, PurchaseMicros: cost}))
	result, err := store.Settle(ctx, c.ID)
	require.NoError(t, err)
	require.EqualValues(t, 1, result.Charged)
	return c.ID
}

func TestCreditCorrectionRestoresOriginalTeamAndBudgetsOnce(t *testing.T) {
	f := sharedFixture(t, 1000)
	ctx := t.Context()
	scope := f.member.ScopeID
	project, run := entrypointProject(t, f.db, f.member), uuid.New()
	_, _, _, operator := fixture(t, 30)
	entrypointProject(t, f.db, operator)
	entrypointSession(t, f.db, operator)
	admin := pg.New(f.db, operator, aigateway.Authority)
	require.NoError(t, f.db.Exec(`UPDATE identity."user" SET platform_role='creator' WHERE id IN ?`, []uuid.UUID{f.admin.ID, f.owner.ID, f.member.ID}).Error)
	f.admin.PlatformRole = "creator"
	f.owner.PlatformRole = "creator"
	f.member.PlatformRole = "creator"
	require.NoError(t, f.teams.ChangeCredit(ctx, f.admin, f.team, creditChange(f.member, 0, "set", 1)))
	require.NoError(t, admin.SetBudget(ctx, scope, project, 10))
	require.NoError(t, f.db.Exec("INSERT INTO ai.budget(scope_id,id,limit_credits) VALUES(?,?,5)", scope, run).Error)
	store := pg.New(f.db, f.member, aigateway.Authority)
	request := settleForCorrection(t, store, f.member, f.model, project, run)
	preview, err := admin.CreditSettlement(ctx, request)
	require.NoError(t, err)
	require.True(t, preview.CanCorrect)
	require.Equal(t, scope, preview.ScopeID)
	require.Equal(t, f.member.ID, preview.ActorID)
	require.EqualValues(t, 1, preview.Credits)
	require.Equal(t, "team", preview.Payer)
	check := func(available, used, budget int64) {
		t.Helper()
		page, _, err := f.teams.TeamCredits(ctx, f.owner, f.team, billing.TeamCreditFilter{})
		require.NoError(t, err)
		require.Equal(t, available, page.Available)
		self, _, err := f.teams.TeamCredits(ctx, f.member, f.team, billing.TeamCreditFilter{})
		require.NoError(t, err)
		require.Equal(t, used, self.Members[0].Spent)
		require.Zero(t, self.Members[0].Held)
		require.Equal(t, int64(1)-used, self.Available)
		require.Empty(t, self.Entries)
		var total int64
		require.NoError(t, f.db.Raw("SELECT sum(spent) FROM ai.budget WHERE scope_id=?", scope).Row().Scan(&total))
		require.Equal(t, budget, total)
	}
	check(999, 1, 2)
	input := domain.CreditCorrectionRequest{SettlementID: preview.SettlementID, Reason: "经原单核对，重复计费"}
	for _, actor := range []identity.Principal{f.admin, f.owner, f.member} {
		reader := pg.New(f.db, actor, aigateway.Authority)
		_, err = reader.CreditSettlement(ctx, request)
		require.ErrorIs(t, err, domain.ErrForbidden)
		_, err = reader.CorrectCredits(ctx, request, uuid.New(), input, aigateway.CorrectionProof)
		require.ErrorIs(t, err, domain.ErrForbidden)
	}
	_, err = admin.CorrectCredits(ctx, request, uuid.New(), input, aigateway.CorrectionProof)
	require.ErrorIs(t, err, identity.ErrReauthenticationRequired)
	require.NoError(t, f.db.Exec("UPDATE identity.user_session SET reauth_at=clock_timestamp(),reauth_epoch=credential_revision WHERE id=?", operator.SessionID).Error)
	_, err = admin.CorrectCredits(ctx, uuid.New(), uuid.New(), input, aigateway.CorrectionProof)
	require.ErrorIs(t, err, domain.ErrSettlementMissing)
	t.Run("held credits count toward the original account limit", func(t *testing.T) {
		tx := f.db.Begin()
		require.NoError(t, tx.Error)
		defer tx.Rollback()
		require.NoError(t, tx.Exec("UPDATE ai.account SET available=?,held=1 WHERE scope_id=?", billing.MaxWholeCredits-1, scope).Error)
		scoped := pg.New(tx, operator, aigateway.Authority)
		_, err := scoped.CorrectCredits(t.Context(), request, uuid.New(), input, aigateway.CorrectionProof)
		require.ErrorIs(t, err, domain.ErrCorrectionConflict)
		var available, held, spent, corrections int64
		require.NoError(t, tx.Raw(`SELECT available,held,
			(SELECT sum(spent) FROM ai.budget WHERE scope_id=a.scope_id),
			(SELECT count(*) FROM ai.money_event WHERE request_id=? AND kind='correction')
			FROM ai.account a WHERE scope_id=?`, request, scope).Row().Scan(&available, &held, &spent, &corrections))
		require.Equal(t, billing.MaxWholeCredits-1, available)
		require.EqualValues(t, 1, held)
		require.EqualValues(t, 2, spent)
		require.Zero(t, corrections)
	})
	check(999, 1, 2)
	type result struct {
		receipt domain.CreditSettlement
		err     error
	}
	results := make(chan result, 6)
	key := uuid.New()
	for range cap(results) {
		go func() {
			r, err := admin.CorrectCredits(ctx, request, key, input, aigateway.CorrectionProof)
			results <- result{r, err}
		}()
	}
	var event uuid.UUID
	for range cap(results) {
		r := <-results
		require.NoError(t, r.err)
		require.NotNil(t, r.receipt.CorrectionID)
		if event == uuid.Nil {
			event = *r.receipt.CorrectionID
		}
		require.Equal(t, event, *r.receipt.CorrectionID)
		require.False(t, r.receipt.CanCorrect)
		require.Equal(t, operator.ID, *r.receipt.OperatorID)
		require.Equal(t, input.Reason, r.receipt.Reason)
	}
	_, err = admin.CorrectCredits(ctx, request, uuid.New(), input, aigateway.CorrectionProof)
	require.ErrorIs(t, err, domain.ErrCorrectionConflict)
	input.Reason = "不能复用凭据修改原因"
	_, err = admin.CorrectCredits(ctx, request, key, input, aigateway.CorrectionProof)
	require.ErrorIs(t, err, domain.ErrCorrectionConflict)
	check(1000, 0, 0)
	wallet, err := (&aigateway.Runtime{DB: f.db}).Wallet(ctx, f.member, nil, 20)
	require.NoError(t, err)
	require.Equal(t, "0", wallet.RedeemedToday)
	require.Equal(t, "1", wallet.GeneralCredits)
	require.Empty(t, wallet.Entries)
	page, _, err := f.teams.TeamCredits(ctx, f.owner, f.team, billing.TeamCreditFilter{RequestID: request})
	require.NoError(t, err)
	require.Len(t, page.Entries, 3)
	require.Equal(t, "correction", page.Entries[0].Kind)
	require.Equal(t, f.member.ID, page.Entries[0].ActorID)
	require.EqualValues(t, -1, page.Entries[0].SpentDelta)
	// The original settlement and provider charge remain auditable.
	replay, err := store.Settle(ctx, request)
	require.NoError(t, err)
	require.EqualValues(t, 1, replay.Charged)
	check(1000, 0, 0)
}

func TestCreditCorrectionHTTPReturnsPersonalCreditsWithoutTouchingLaterBudgets(t *testing.T) {
	db, _, m, a := fixture(t, 20)
	ctx := t.Context()
	project := entrypointProject(t, db, a)
	entrypointSession(t, db, a)
	admin := pg.New(db, a, aigateway.Authority)
	id := settleForCorrection(t, admin, a, m, project, uuid.Nil)
	require.NoError(t, admin.SetBudget(ctx, a.ScopeID, project, 10))
	_ = settleForCorrection(t, admin, a, m, project, uuid.Nil)
	require.NoError(t, db.Exec("UPDATE identity.user_session SET reauth_at=clock_timestamp(),reauth_epoch=credential_revision WHERE id=?", a.SessionID).Error)
	server := gin.New()
	api := server.Group("/api")
	session := api.Group("", func(c *gin.Context) { c.Set("principal", a) })
	gatewayhttp.New(db, aigateway.Authority, nil, nil).WithCorrectionProof(aigateway.CorrectionProof).Register(api, session)
	key := uuid.NewString()
	fetch := func(method, suffix, body string, expected int) domain.CreditSettlement {
		t.Helper()
		req := httptest.NewRequestWithContext(ctx, method, "/api/ai/admin/credits/settlements/"+id.String()+suffix, bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", key)
		w := httptest.NewRecorder()
		server.ServeHTTP(w, req)
		require.Equal(t, expected, w.Code, w.Body.String())
		require.NotContains(t, w.Body.String(), "secret result")
		var out domain.CreditSettlement
		if expected == 200 {
			require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &out))
		}
		return out
	}
	row := fetch("GET", "", "", 200)
	require.Equal(t, "personal", row.Payer)
	require.True(t, row.CanCorrect)
	fetch("POST", "/correction", `{"settlement_id":"`+row.SettlementID.String()+`","credits":400,"reason":"禁止客户端修改金额"}`, 400)
	body := `{"settlement_id":"` + row.SettlementID.String() + `","reason":"经核实为重复扣费"}`
	receipt := fetch("POST", "/correction", body, 200)
	require.NotNil(t, receipt.CorrectionID)
	require.Equal(t, receipt, fetch("POST", "/correction", body, 200))
	require.Equal(t, receipt, fetch("GET", "", "", 200))
	var spent int64
	require.NoError(t, db.Raw("SELECT spent FROM ai.budget WHERE scope_id=? AND id=?", a.ScopeID, project).Row().Scan(&spent))
	require.EqualValues(t, 1, spent)
	wallet, err := (&aigateway.Runtime{DB: db}).Wallet(ctx, a, nil, 20)
	require.NoError(t, err)
	require.Equal(t, "19", wallet.GeneralCredits)
	require.Equal(t, "1", wallet.RedeemedToday)
	require.Equal(t, "correction", wallet.Entries[0].Kind)
	require.Equal(t, "corrected", wallet.Entries[0].RequestCharge.State)
	movements, err := admin.CreditAccountMovements(ctx, pg.MovementFilter{Scope: &a.ScopeID, Days: 30, Limit: 20, Kind: "correction", AsOf: time.Now()})
	require.NoError(t, err)
	require.Len(t, movements.Items, 1)
}
