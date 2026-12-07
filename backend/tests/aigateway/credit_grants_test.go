package aigateway_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	gatewayhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/http"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestCreditGrantImmediateIssuanceAndPendingWithdrawal(t *testing.T) {
	db, wallet, _, operator := fixture(t, 10)
	_, _, _, reviewer := fixture(t)
	_, _, _, user := fixture(t)
	for _, actor := range []identity.Principal{operator, reviewer, user} {
		require.NoError(t, db.Exec(`UPDATE identity."user" SET email_key=?,email_verified_at=clock_timestamp() WHERE id=?`, actor.ID.String()+"@credit-fixture.invalid", actor.ID).Error)
		entrypointSession(t, db, actor)
	}
	require.NoError(t, db.Exec(`UPDATE identity."user" SET platform_role='creator' WHERE id=?`, user.ID).Error)
	user.PlatformRole = "creator"
	engine := gin.New()
	api := engine.Group("/api")
	session := api.Group("", func(c *gin.Context) {
		actors := map[string]identity.Principal{"operator": operator, "reviewer": reviewer, "creator": user}
		c.Set("principal", actors[c.GetHeader("X-Test-Actor")])
	})
	gatewayhttp.New(db, aigateway.Authority, nil, nil).Register(api, session)

	post := func(actor, route string, body any) *httptest.ResponseRecorder {
		payload, err := json.Marshal(body)
		if err != nil {
			panic(err)
		}
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/ai/admin/credits"+route, bytes.NewReader(payload))
		req.Header.Set("X-Test-Actor", actor)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)
		return w
	}
	walletFacts := func() int64 {
		t.Helper()
		var count int64
		require.NoError(t, db.Raw("SELECT count(*) FROM infra.outbox WHERE topic='glowloom.ai.wallet_changed' AND partition_key=?", operator.ScopeID.String()).Scan(&count).Error)
		return count
	}
	require.Equal(t, 404, post("operator", "", map[string]any{}).Code)
	initialFacts := walletFacts()
	in := domain.CreditGrantInput{ScopeID: operator.ScopeID, Key: "approval-" + uuid.NewString(), Credits: 25, Reason: "验收赠送"}
	require.Equal(t, 403, post("creator", "/issue", in).Code)
	require.Equal(t, 400, post("operator", "/issue", map[string]any{"scope_id": in.ScopeID, "key": in.Key, "credits": 2.5, "reason": in.Reason}).Code)
	require.Equal(t, 400, post("operator", "/issue", map[string]any{"scope_id": in.ScopeID, "key": in.Key, "credits": 25, "reason": in.Reason, "expires_at": "2027-01-01"}).Code)
	results := make([]*httptest.ResponseRecorder, 4)
	var group sync.WaitGroup
	for i := range results {
		group.Go(func() { results[i] = post("operator", "/issue", in) })
	}
	group.Wait()
	for _, res := range results {
		require.Equal(t, 201, res.Code, res.Body.String())
		require.Equal(t, results[0].Body.String(), res.Body.String())
	}
	var issued domain.CreditGrantOrder
	require.NoError(t, json.Unmarshal(results[0].Body.Bytes(), &issued))
	require.Equal(t, "issued", issued.State)
	require.Equal(t, operator.ID, *issued.DecidedBy)
	require.NotNil(t, issued.EventID)
	changed := in
	changed.ScopeID = reviewer.ScopeID
	require.Equal(t, 409, post("operator", "/issue", changed).Code)
	changed = in
	changed.Reason = "不同原因"
	require.Equal(t, 409, post("operator", "/issue", changed).Code)
	require.Equal(t, 403, post("creator", "/"+issued.ID.String()+"/issue", nil).Code)
	require.Equal(t, 409, post("operator", "/"+issued.ID.String()+"/withdraw", nil).Code)
	balance, err := wallet.Wallet(t.Context(), operator.ScopeID)
	require.NoError(t, err)
	require.EqualValues(t, 35, balance["available"])
	projected, err := (&aigateway.Runtime{DB: db}).Wallet(t.Context(), operator, nil, 10)
	require.NoError(t, err)
	require.Equal(t, "35", projected.GeneralCredits)
	require.Equal(t, *issued.EventID, projected.Entries[0].ID)
	require.Equal(t, "promotional", projected.Entries[0].Source)
	require.Equal(t, &issued.ID, projected.Entries[0].GrantOrderID)

	teamID, teamScope := uuid.New(), uuid.New()
	require.NoError(t, db.Exec("INSERT INTO workspace.team(id,name,created_by) VALUES(?,?,?)", teamID, "积分发放验收团队", operator.ID).Error)
	require.NoError(t, db.Exec("INSERT INTO workspace.creation_scope(id,kind,team_id,physical_scope_id) VALUES(?,'team',?,?)", teamScope, teamID, operator.OrgID).Error)
	targets, err := wallet.CreditRecipients(t.Context(), "积分发放验收团队", "team")
	require.NoError(t, err)
	require.Contains(t, targets, pg.CreditRecipient{ScopeID: teamScope, Kind: "team", Label: "积分发放验收团队"})
	targets, err = wallet.CreditRecipients(t.Context(), teamScope.String(), "personal")
	require.NoError(t, err)
	require.Empty(t, targets)
	_, err = wallet.CreditRecipients(t.Context(), "", "invalid")
	require.ErrorIs(t, err, domain.ErrInvalid)
	teamGrant := domain.CreditGrantInput{ScopeID: teamScope, Key: uuid.NewString(), Credits: 18, Reason: "团队测试积分"}
	response := post("operator", "/issue", teamGrant)
	require.Equal(t, 201, response.Code, response.Body.String())
	require.Equal(t, response.Body.String(), post("operator", "/issue", teamGrant).Body.String())
	var teamOrder domain.CreditGrantOrder
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &teamOrder))
	require.Equal(t, "team", teamOrder.RecipientKind)
	require.Equal(t, teamScope, teamOrder.ScopeID)
	var teamBalance int64
	require.NoError(t, db.Raw("SELECT available FROM ai.account WHERE scope_id=?", teamScope).Scan(&teamBalance).Error)
	require.EqualValues(t, 18, teamBalance)
	personal, err := (&aigateway.Runtime{DB: db}).Wallet(t.Context(), operator, nil, 10)
	require.NoError(t, err)
	require.Equal(t, "35", personal.GeneralCredits)
	newPending := func() uuid.UUID {
		id := uuid.New()
		require.NoError(t, db.Exec("INSERT INTO ai.credit_grant_order(id,source_key,scope_id,proposer_id,credits,reason,recipient_kind,recipient_label) VALUES(?,?,?,?,1,'待处理测试','personal','AI Test')", id, id.String(), operator.ScopeID, operator.ID).Error)
		return id
	}
	pending := newPending()
	path := "/" + pending.String() + "/withdraw"
	require.Equal(t, 403, post("reviewer", path, nil).Code)
	first := post("operator", path, nil)
	require.Equal(t, 200, first.Code)
	require.Contains(t, first.Body.String(), "withdrawn")
	require.Equal(t, first.Body.String(), post("operator", path, nil).Body.String())
	require.Equal(t, 409, post("operator", "/"+pending.String()+"/issue", nil).Code)
	require.Equal(t, initialFacts+1, walletFacts())
	pending = newPending()
	decisions := make([]*httptest.ResponseRecorder, 2)
	group.Go(func() { decisions[0] = post("operator", "/"+pending.String()+"/issue", nil) })
	group.Go(func() { decisions[1] = post("operator", "/"+pending.String()+"/withdraw", nil) })
	group.Wait()
	require.ElementsMatch(t, []int{200, 409}, []int{decisions[0].Code, decisions[1].Code})
	var events int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.money_event WHERE event_key=?", "credit-order/"+pending.String()).Row().Scan(&events))
	if decisions[0].Code == 200 {
		require.Equal(t, 1, events)
	} else {
		require.Zero(t, events)
	}
	in.Key = uuid.NewString()
	require.NoError(t, db.Exec("UPDATE ai.account SET available=92233720368547 WHERE scope_id=?", operator.ScopeID).Error)
	before := walletFacts()
	require.Equal(t, 409, post("operator", "/issue", in).Code)
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.credit_grant_order WHERE source_key=?", in.Key).Row().Scan(&events))
	require.Zero(t, events)
	require.Equal(t, before, walletFacts())
}
