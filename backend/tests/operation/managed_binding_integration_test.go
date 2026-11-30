package operation_test

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	pgoperation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

func TestManagedDispatchRejectsUnboundOperation(t *testing.T) {
	database := operationStoreDB(t)
	identity, store := seedDispatchCall(t, database, true)
	require.NoError(t, database.Exec(`UPDATE catalog.provider SET adapter_key='openrouter' WHERE id=(SELECT m.provider_id FROM catalog.model_profile m JOIN catalog.model_profile_version v ON v.model_profile_id=m.id WHERE v.id=?)`, identity.ModelProfileVersionID).Error)
	dispatch, err := store.ClaimProviderDispatch(t.Context(), identity)
	require.ErrorIs(t, err, application.ErrWorkflowModelUnavailable)
	require.False(t, dispatch.Claimed)
}

func TestManagedBindingKeepsOriginalCredentialAfterRotation(t *testing.T) {
	database := operationStoreDB(t)
	fixture := seedManagedFixture(t, database)
	identity, store := fixture.identity, fixture.store
	provider := struct{ ID uuid.UUID }{fixture.provider}
	config, credential := fixture.config, fixture.credential
	dispatch, err := store.ClaimProviderDispatch(t.Context(), identity)
	require.NoError(t, err)
	require.True(t, dispatch.Claimed)
	require.NoError(t, database.Exec(`UPDATE catalog.provider_credential SET status='draining' WHERE id=?`, credential).Error)
	replacement := uuid.New()
	require.NoError(t, database.Exec(`INSERT INTO catalog.provider_credential(id,provider_id,label,last4,ciphertext,key_id,status) VALUES(?,?,'fixture','test',decode('abcd','hex'),'test','active')`, replacement, provider.ID).Error)
	saved, err := store.LoadManagedCredential(t.Context(), identity.OperationID)
	require.NoError(t, err)
	require.Equal(t, credential, saved.CredentialID)
	require.Equal(t, config, saved.ConfigVersionID)
	dispatch, err = store.ClaimProviderDispatch(t.Context(), identity)
	require.NoError(t, err)
	require.False(t, dispatch.Claimed)
	require.NoError(t, database.Exec(`UPDATE catalog.provider_credential SET status='disabled' WHERE id=?`, credential).Error)
	_, err = store.LoadManagedCredential(t.Context(), identity.OperationID)
	require.ErrorIs(t, err, application.ErrWorkflowModelUnavailable)
}

type managedFixture struct {
	identity                              application.ProviderDispatchIdentity
	store                                 *pgoperation.Store
	provider, config, release, credential uuid.UUID
}

func seedManagedFixture(t *testing.T, database *gorm.DB) managedFixture {
	t.Helper()
	f := seedUnverifiedManagedFixture(t, database)
	seedDispatchModeEvidence(t, database, f)
	return f
}

func seedUnverifiedManagedFixture(t *testing.T, database *gorm.DB) managedFixture {
	t.Helper()
	identity, store := seedDispatchCall(t, database, true)
	var provider struct{ ID uuid.UUID }
	require.NoError(t, database.Raw(`SELECT m.provider_id AS id FROM catalog.model_profile m JOIN catalog.model_profile_version v ON v.model_profile_id=m.id WHERE v.id=?`, identity.ModelProfileVersionID).Scan(&provider).Error)
	config, release, credential := uuid.New(), uuid.New(), uuid.New()
	require.NoError(t, database.Exec(`UPDATE catalog.provider SET adapter_key='openrouter',region='overseas',status='active' WHERE id=?`, provider.ID).Error)
	require.NoError(t, database.Exec(`INSERT INTO catalog.provider_config_version(id,provider_id,preset_version_id,version_no,config,content_hash) SELECT ?,?,'6da07a11-0000-4000-8000-000000000002',1,payload->'config',content_hash FROM catalog.provider_preset_version WHERE id='6da07a11-0000-4000-8000-000000000002'`, config, provider.ID).Error)
	require.NoError(t, database.Exec(`INSERT INTO catalog.model_release(id,model_id,model_version_id,price_version_id,config_version_id,upstream_cost,status) SELECT ?,model_profile_id,?,?,?,'{}','active' FROM catalog.model_profile_version WHERE id=?`, release, identity.ModelProfileVersionID, identity.PriceRuleVersionID, config, identity.ModelProfileVersionID).Error)
	require.NoError(t, database.Exec(`UPDATE catalog.model_profile SET active_release_id=?,status='active' WHERE id=(SELECT model_profile_id FROM catalog.model_profile_version WHERE id=?)`, release, identity.ModelProfileVersionID).Error)
	require.NoError(t, database.Exec(`UPDATE catalog.provider_credential SET status='disabled' WHERE provider_id=?`, provider.ID).Error)
	require.NoError(t, database.Exec(`INSERT INTO catalog.provider_credential(id,provider_id,label,last4,ciphertext,key_id,status) VALUES(?,?,'fixture','test',decode('abcd','hex'),'test','active')`, credential, provider.ID).Error)
	require.NoError(t, database.Exec(`INSERT INTO operation.provider_binding(operation_id,release_id) VALUES(?,?)`, identity.OperationID, release).Error)
	return managedFixture{identity: identity, store: store, provider: provider.ID, config: config, release: release, credential: credential}
}

func seedDispatchModeEvidence(t *testing.T, database *gorm.DB, f managedFixture) {
	t.Helper()
	identity, release, credential := f.identity, f.release, f.credential
	// A normal dispatch fixture represents a released mode with a completed
	// synthetic validation on this credential. It never calls a live supplier.
	evidence := uuid.New()
	require.NoError(t, database.Exec(`INSERT INTO operation.operation(id,project_id,target_type,capability,mode,input_hash,origin,status,region,model_profile_version_id,price_rule_version_id)
 SELECT ?,project_id,'free',capability,mode,?, 'system','completed',region,model_profile_version_id,price_rule_version_id FROM operation.operation WHERE id=?`, evidence, uuid.NewString(), identity.OperationID).Error)
	require.NoError(t, database.Exec(`INSERT INTO operation.provider_binding(operation_id,release_id) VALUES(?,?)`, evidence, release).Error)
	require.NoError(t, database.Exec(`INSERT INTO operation.provider_credential_binding(operation_id,credential_id) VALUES(?,?)`, evidence, credential).Error)
	require.NoError(t, database.Exec(`INSERT INTO catalog.model_validation(id,release_id,credential_id,adapter_version,mode,input_digest,operation_id,status,evidence,completed_at) SELECT ?,?,?,'ai-provider-v1',mode,input_hash,id,'succeeded','{"kind":"real_provider"}',now() FROM operation.operation WHERE id=?`, uuid.New(), release, credential, evidence).Error)
}

func TestManagedDispatchEmergencyStopPreventsCredentialBinding(t *testing.T) {
	db := operationStoreDB(t)
	f := seedManagedFixture(t, db)
	preset := uuid.New()
	// Use a dedicated preset so the global built-in remains available to other fixtures.
	require.NoError(t, db.Exec(`INSERT INTO catalog.provider_preset(id,slug,origin,emergency_disabled) VALUES(?,?,'custom',true)`, preset, "test-"+preset.String()).Error)
	version := uuid.New()
	require.NoError(t, db.Exec(`INSERT INTO catalog.provider_preset_version(id,preset_id,version_no,payload,content_hash) SELECT ?,?,1,payload,content_hash FROM catalog.provider_preset_version WHERE id='6da07a11-0000-4000-8000-000000000002'`, version, preset).Error)
	require.NoError(t, db.Exec(`UPDATE catalog.provider_config_version SET preset_version_id=? WHERE id=?`, version, f.config).Error)
	result, err := f.store.ClaimProviderDispatch(t.Context(), f.identity)
	require.ErrorIs(t, err, application.ErrWorkflowModelUnavailable)
	require.False(t, result.Claimed)
	var count int64
	require.NoError(t, db.Raw(`SELECT count(*) FROM operation.provider_credential_binding WHERE operation_id=?`, f.identity.OperationID).Scan(&count).Error)
	require.Zero(t, count)
}

func TestRotatedKeyNeedsOwnValidationBeforePaidDispatch(t *testing.T) {
	db := operationStoreDB(t)
	f := seedManagedFixture(t, db)
	require.NoError(t, db.Exec("UPDATE catalog.provider_credential SET status='draining' WHERE id=?", f.credential).Error)
	require.NoError(t, db.Exec("INSERT INTO catalog.provider_credential(id,provider_id,label,last4,ciphertext,key_id,status) VALUES(?,?,'next','test',decode('abcd','hex'),'test','active')", uuid.New(), f.provider).Error)
	result, err := f.store.ClaimProviderDispatch(t.Context(), f.identity)
	require.ErrorIs(t, err, application.ErrWorkflowModelUnavailable)
	require.False(t, result.Claimed)
	var n int
	require.NoError(t, db.Raw("SELECT count(*) FROM operation.provider_credential_binding WHERE operation_id=?", f.identity.OperationID).Scan(&n).Error)
	require.Zero(t, n)
}

func TestCreateQuoteSnapshotFreezesManagedReleaseAndPool(t *testing.T) {
	db := operationStoreDB(t)
	actor, projectID := operationStoreProject(t, db)
	f := seedManagedFixture(t, db)
	newQuote := func() pgoperation.QuoteItem {
		item := quotedSnapshotItem(projectID, 1)
		item.Operation.ModelProfileVersionID = &f.identity.ModelProfileVersionID
		item.Operation.PriceRuleVersionID = &f.identity.PriceRuleVersionID
		return item
	}
	assertBinding := func(t *testing.T, opID uuid.UUID, wantPool *uuid.UUID) {
		t.Helper()
		var release uuid.UUID
		var pool *uuid.UUID
		require.NoError(t, db.Raw(`SELECT b.release_id,p.version_id FROM operation.provider_binding b
			LEFT JOIN operation.route_pool_binding p ON p.operation_id=b.operation_id WHERE b.operation_id=?`, opID).Row().Scan(&release, &pool))
		require.Equal(t, f.release, release)
		require.Equal(t, wantPool, pool)
	}
	store := operationStore(db)
	unpooled := newQuote()
	require.NoError(t, store.CreateQuoteSnapshot(t.Context(), actor, nil, []pgoperation.QuoteItem{unpooled}))
	assertBinding(t, unpooled.Operation.ID, nil)

	older, latest := uuid.New(), uuid.New()
	// The newest revision wins even if its row was inserted first.
	require.NoError(t, db.Exec(`INSERT INTO catalog.route_pool_version(id,primary_release_id,revision,created_by)
		VALUES (?,?,2,?),(?,?,1,?)`, latest, f.release, actor.ID, older, f.release, actor.ID).Error)
	pooled := newQuote()
	require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
		require.NoError(t, tx.Exec("SET LOCAL ROLE glowloom_app").Error)
		require.NoError(t, operationStore(tx).CreateQuoteSnapshot(t.Context(), actor, nil, []pgoperation.QuoteItem{pooled}))
		var locked uuid.UUID
		lockErr := db.Raw("SELECT id FROM catalog.provider WHERE id=? FOR UPDATE NOWAIT", f.provider).Row().Scan(&locked)
		var pgErr *pgconn.PgError
		require.ErrorAs(t, lockErr, &pgErr)
		require.Equal(t, "55P03", pgErr.Code)
		return nil
	}))
	assertBinding(t, pooled.Operation.ID, &latest)

	t.Run("waits for publication before selecting pool", func(t *testing.T) {
		publisher, _ := operationStoreProject(t, db)
		publish := db.Begin()
		require.NoError(t, publish.Error)
		defer publish.Rollback()
		var publisherPID int
		require.NoError(t, publish.Raw("SELECT pg_backend_pid()").Row().Scan(&publisherPID))
		var locked uuid.UUID
		require.NoError(t, publish.Raw("SELECT id FROM catalog.model_release WHERE id=? FOR UPDATE", f.release).Row().Scan(&locked))
		published := uuid.New()
		require.NoError(t, publish.Exec(`INSERT INTO catalog.route_pool_version(id,primary_release_id,revision,created_by)
			VALUES (?,?,3,?)`, published, f.release, publisher.ID).Error)

		item := newQuote()
		quotePID := make(chan int, 1)
		quoteResult := make(chan error, 1)
		go func() {
			quoteResult <- db.WithContext(t.Context()).Transaction(func(tx *gorm.DB) error {
				var pid int
				if err := tx.Raw("SELECT pg_backend_pid()").Row().Scan(&pid); err != nil {
					return err
				}
				quotePID <- pid
				return operationStore(tx).CreateQuoteSnapshot(t.Context(), actor, nil, []pgoperation.QuoteItem{item})
			})
		}()
		var pid int
		select {
		case pid = <-quotePID:
		case err := <-quoteResult:
			t.Fatalf("quote transaction exited before trying the lock: %v", err)
		case <-time.After(5 * time.Second):
			t.Fatal("quote transaction did not start")
		}
		require.Eventually(t, func() bool {
			var blocked bool
			err := db.Raw("SELECT ? = ANY(pg_blocking_pids(?))", publisherPID, pid).Row().Scan(&blocked)
			return err == nil && blocked
		}, 5*time.Second, 10*time.Millisecond)
		require.NoError(t, publish.Commit().Error)
		select {
		case err := <-quoteResult:
			require.NoError(t, err)
		case <-time.After(5 * time.Second):
			t.Fatal("quote did not finish after publication committed")
		}
		assertBinding(t, item.Operation.ID, &published)
	})

	agent := newQuote()
	agent.Operation.Origin = string(domain.OriginAgent)
	require.NoError(t, store.CreateQuoteSnapshot(t.Context(), actor, nil, []pgoperation.QuoteItem{agent}))
	assertBinding(t, agent.Operation.ID, nil)

	require.NoError(t, db.Exec(`UPDATE catalog.model_profile_version SET limits='{"provider_endpoint":"verified-fixture"}' WHERE id=?`, f.identity.ModelProfileVersionID).Error)
	pinned := newQuote()
	require.NoError(t, store.CreateQuoteSnapshot(t.Context(), actor, nil, []pgoperation.QuoteItem{pinned}))
	assertBinding(t, pinned.Operation.ID, nil)

	stale := newQuote()
	stalePrice := uuid.New()
	stale.Operation.PriceRuleVersionID = &stalePrice
	require.ErrorIs(t, store.CreateQuoteSnapshot(t.Context(), actor, nil, []pgoperation.QuoteItem{stale}), application.ErrWorkflowModelUnavailable)
	var count int64
	require.NoError(t, db.Raw("SELECT count(*) FROM operation.operation WHERE id=?", stale.Operation.ID).Row().Scan(&count))
	require.Zero(t, count)
}

func TestRoutePoolFreezesActualBackupCredentialAndTariff(t *testing.T) {
	db := operationStoreDB(t)
	a, b := seedManagedFixture(t, db), seedManagedFixture(t, db)
	var buyer identityapp.Principal
	require.NoError(t, db.Raw(`SELECT u.id,u.org_id,u.role FROM identity."user" u
		JOIN workspace.project p ON p.org_id=u.org_id WHERE p.id=?`, a.identity.ProjectID).Scan(&buyer).Error)
	buyer = identityfixture.Session(t, db, buyer)
	require.NoError(t, db.Exec("UPDATE workspace.project SET allow_overseas_models=true WHERE id=?", a.identity.ProjectID).Error)
	baseCost := uuid.Nil
	for _, f := range []managedFixture{a, b} {
		tariff := uuid.New()
		if f.provider == b.provider {
			baseCost = tariff
		}
		require.NoError(t, db.Exec(`UPDATE catalog.provider SET current_config_version_id=? WHERE id=?`, f.config, f.provider).Error)
		require.NoError(t, db.Exec(`UPDATE catalog.model_profile_version SET limits='{"provider_endpoint":"verified-fixture"}' WHERE id=?`, f.identity.ModelProfileVersionID).Error)
		require.NoError(t, db.Exec(`UPDATE catalog.model_release SET upstream_cost='{"currency":"CNY","max_micros":1000}' WHERE id=?`, f.release).Error)
		require.NoError(t, db.Exec(`INSERT INTO catalog.price_rule_version(id,model_profile_id,version_no,unit,rule,effective_from) SELECT ?,model_profile_id,2,unit,rule,now() FROM catalog.price_rule_version WHERE id=?`, tariff, f.identity.PriceRuleVersionID).Error)
		require.NoError(t, db.Exec(`UPDATE catalog.price_rule_version SET rule=rule||jsonb_build_object('procurement_price_version_id',?::text) WHERE id=?`, tariff, f.identity.PriceRuleVersionID).Error)
	}
	// Only the backup is pinned to this aggregator endpoint.
	require.NoError(t, db.Exec("UPDATE catalog.model_profile_version SET limits='{}' WHERE id=?", a.identity.ModelProfileVersionID).Error)
	ver := uuid.New()
	require.NoError(t, db.Exec("INSERT INTO catalog.route_pool_version(id,primary_release_id,revision,created_by) VALUES(?,?,1,?)", ver, a.release, buyer.ID).Error)
	require.NoError(t, db.Exec("INSERT INTO catalog.route_pool_member(version_id,release_id,priority) VALUES(?,?,0),(?,?,1)", ver, a.release, ver, b.release).Error)
	require.NoError(t, db.Exec("INSERT INTO operation.route_pool_binding(operation_id,version_id) VALUES(?,?)", a.identity.OperationID, ver).Error)
	require.NoError(t, db.Exec("UPDATE catalog.provider_credential SET status='disabled' WHERE id=?", a.credential).Error)
	newPool := uuid.New()
	require.NoError(t, db.Exec("INSERT INTO catalog.route_pool_version(id,primary_release_id,revision,created_by) VALUES(?,?,2,?)", newPool, a.release, buyer.ID).Error)
	require.NoError(t, db.Exec("INSERT INTO catalog.route_pool_member(version_id,release_id,priority) VALUES(?,?,0)", newPool, a.release).Error)
	quoted, err := a.store.FindOperation(t.Context(), buyer, a.identity.ProjectID, a.identity.OperationID)
	require.NoError(t, err)
	model, price, err := a.store.ReadCurrentQuoteCatalog(t.Context(), buyer, quoted, time.Now())
	require.NoError(t, err)
	require.Equal(t, quoted.ModelProfileVersionID, model)
	require.Equal(t, quoted.PriceRuleVersionID, price)
	dispatch, err := a.store.ClaimProviderDispatch(t.Context(), a.identity)
	require.NoError(t, err)
	require.True(t, dispatch.Claimed)
	got, err := a.store.LoadManagedCredential(t.Context(), a.identity.OperationID)
	require.NoError(t, err)
	require.Equal(t, b.credential, got.CredentialID)
	var actual uuid.UUID
	require.NoError(t, db.Raw("SELECT procurement_price_id FROM operation.route_delivery WHERE operation_id=?", a.identity.OperationID).Row().Scan(&actual))
	require.Equal(t, baseCost, actual)
	again, err := a.store.ClaimProviderDispatch(t.Context(), a.identity)
	require.NoError(t, err)
	require.False(t, again.Claimed)

	require.NoError(t, db.Exec("UPDATE catalog.provider_credential SET status='active' WHERE id=?", a.credential).Error)
	replaced, err := a.store.ClaimUnsentBackup(t.Context(), a.identity, b.credential)
	require.NoError(t, err)
	require.True(t, replaced)
	recovered, err := a.store.LoadManagedCredential(t.Context(), a.identity.OperationID)
	require.NoError(t, err)
	require.Equal(t, a.credential, recovered.CredentialID)
	replaced, err = a.store.ClaimUnsentBackup(t.Context(), a.identity, b.credential)
	require.NoError(t, err)
	require.False(t, replaced)
}

func TestTwoConnectionsCompeteForOneSharedAccountSlot(t *testing.T) {
	db := operationStoreDB(t)
	a, b := seedManagedFixture(t, db), seedManagedFixture(t, db)
	require.NoError(t, db.Exec("UPDATE catalog.provider SET quota_group=?,concurrency_limit=1 WHERE id IN ?", uuid.NewString(), []uuid.UUID{a.provider, b.provider}).Error)
	start := make(chan struct{})
	results := make(chan error, 2)
	for _, f := range []managedFixture{a, b} {
		go func() { <-start; _, err := f.store.ClaimProviderDispatch(t.Context(), f.identity); results <- err }()
	}
	close(start)
	first, second := <-results, <-results
	if first == nil {
		require.ErrorIs(t, second, application.ErrManagedCapacity)
	} else {
		require.ErrorIs(t, first, application.ErrManagedCapacity)
		require.NoError(t, second)
	}
}

func TestSeedreamSharesImagesPerMinuteAcrossKeys(t *testing.T) {
	db := operationStoreDB(t)
	// Use a fixture SKU with a 3-image budget to exercise the last slot.
	sku := "seedream-ipm-test-" + uuid.NewString()
	group := uuid.NewString()
	require.NoError(t, db.Exec("INSERT INTO catalog.model_image_limit VALUES('volcengine_ark',?,3)", sku).Error)
	var official int
	require.NoError(t, db.Raw("SELECT images_per_minute FROM catalog.model_image_limit WHERE adapter_key='volcengine_ark' AND provider_model_id='doubao-seedream-5-0-flash-260915'").Row().Scan(&official))
	require.Equal(t, 500, official)
	a, b := seedManagedFixture(t, db), seedManagedFixture(t, db)
	for _, f := range []managedFixture{a, b} {
		require.NoError(t, db.Exec("UPDATE catalog.provider SET quota_group=?,adapter_key='volcengine_ark',concurrency_limit=1 WHERE id=?", group, f.provider).Error)
		require.NoError(t, db.Exec("UPDATE catalog.model_profile_version SET provider_model_id=? WHERE id=?", sku, f.identity.ModelProfileVersionID).Error)
		require.NoError(t, db.Exec("UPDATE operation.operation SET output_count=2 WHERE id=?", f.identity.OperationID).Error)
	}
	first, err := a.store.ClaimProviderDispatch(t.Context(), a.identity)
	require.NoError(t, err)
	require.True(t, first.Claimed)
	_, err = b.store.ClaimProviderDispatch(t.Context(), b.identity)
	require.ErrorIs(t, err, application.ErrManagedCapacity)
	require.NoError(t, db.Exec("UPDATE operation.operation SET output_count=1 WHERE id=?", b.identity.OperationID).Error)
	second, err := b.store.ClaimProviderDispatch(t.Context(), b.identity)
	require.NoError(t, err)
	require.True(t, second.Claimed)
}

func TestClosedSynchronousRejectionDoesNotBlockAnotherNode(t *testing.T) {
	db := operationStoreDB(t)
	a, b := seedManagedFixture(t, db), seedManagedFixture(t, db)
	require.NoError(t, db.Exec("UPDATE catalog.provider SET quota_group=?,concurrency_limit=1 WHERE id IN ?", uuid.NewString(), []uuid.UUID{a.provider, b.provider}).Error)
	require.NoError(t, db.Exec("UPDATE catalog.model_profile_version SET supports_query=false WHERE id=?", a.identity.ModelProfileVersionID).Error)
	_, err := a.store.ClaimProviderDispatch(t.Context(), a.identity)
	require.NoError(t, err)
	require.NoError(t, db.Exec("UPDATE operation.operation SET status='manual',capability='image.generate' WHERE id=?", a.identity.OperationID).Error)
	// A missing or ambiguous receipt still consumes capacity.
	_, err = b.store.ClaimProviderDispatch(t.Context(), b.identity)
	require.ErrorIs(t, err, application.ErrManagedCapacity)
	rejection := application.CompleteProviderCallInput{OperationID: a.identity.OperationID, Action: "submit", Attempt: 1, Outcome: application.ProviderCallOutcomeUnknown, State: application.ProviderCallStateUnknown, ErrorCode: "input_content_rejected", HTTPStatus: 400, ProviderLogID: "test-request-1"}
	require.NoError(t, a.store.CompleteProviderCall(t.Context(), rejection))
	rejection.ProviderLogID, rejection.HTTPStatus = "", 0
	require.NoError(t, a.store.CompleteProviderCall(t.Context(), rejection))
	var status int
	var code, id string
	require.NoError(t, db.Raw(`SELECT http_status,response_summary->>'failure_code',response_summary->>'provider_request_id' FROM operation.provider_call WHERE operation_id=? AND action='submit'`, a.identity.OperationID).Row().Scan(&status, &code, &id))
	require.Equal(t, 400, status)
	require.Equal(t, "provider_input_content_rejected", code)
	require.Equal(t, "test-request-1", id)
	claimed, err := b.store.ClaimProviderDispatch(t.Context(), b.identity)
	require.NoError(t, err)
	require.True(t, claimed.Claimed)
}
