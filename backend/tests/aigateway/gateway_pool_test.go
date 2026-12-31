package aigateway_test

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"golang.org/x/sync/errgroup"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	gwmodel "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

func addPoolCredential(t *testing.T, f *releaseFixture, quota string) gwmodel.Credential {
	t.Helper()
	var channel uuid.UUID
	require.NoError(t, f.db.Table("ai.route_verification").Select("channel_id").Where("id = ?", f.cmd.VerificationID).Row().Scan(&channel))
	key, err := f.catalog.AddCredential(t.Context(), channel, catalog.CredentialInput{
		Name: "standby", Secret: gwmodel.CredentialSecret{APIKey: "isolated-text-standby"},
		QuotaGroup: quota, MaxConcurrency: 1, RPMLimit: 10, Weight: 100,
	}, nil)
	require.NoError(t, err)
	return key
}

func TestGatewayPoolCandidates(t *testing.T) {
	f := newTextRelease(t, true)
	sibling := addPoolCredential(t, f, uuid.NewString())
	alias := "retired-" + uuid.NewString()
	require.NoError(t, f.db.Exec("UPDATE ai.logical_model SET legacy_model_ids_json=jsonb_build_array(?::text) WHERE id=?", alias, f.cmd.ModelID).Error)
	for _, code := range []string{f.name, alias} {
		model, pool, err := f.catalog.LoadModelCandidates(t.Context(), code)
		require.NoError(t, err)
		require.Equal(t, f.cmd.ModelID, model.ID)
		require.Len(t, pool, 2)
		require.True(t, pool[0].Credential.ID == sibling.ID || pool[1].Credential.ID == sibling.ID)
	}
	_, _, err := f.catalog.LoadModelCandidates(t.Context(), "unknown-"+uuid.NewString())
	require.ErrorIs(t, err, gwmodel.ErrNotFound)
	require.NoError(t, f.db.Table("ai.channel_credential").Where("id=?", sibling.ID).Update("state", "draining").Error)
	_, pool, err := f.catalog.LoadModelCandidates(t.Context(), f.name)
	require.NoError(t, err)
	require.Len(t, pool, 1)
}

// Approve the second key independently. Merely adding it to the channel must
// never make it a member of a previously reviewed release.
func approvedStandby(t *testing.T, f *releaseFixture) (uuid.UUID, gwmodel.Credential) {
	t.Helper()
	key := addPoolCredential(t, f, uuid.NewString())
	ver, tariff := uuid.New(), uuid.New()
	require.NoError(t, f.db.Exec(`INSERT INTO ai.route_verification
 SELECT ?,v.mode_spec_id,v.route_id,v.channel_id,c.id,c.key_fingerprint,v.base_url,v.upstream_id,c.quota_group,
 'isolated standby',now(),now()+interval '1 hour' FROM ai.route_verification v
 JOIN ai.channel_credential c ON c.channel_id=v.channel_id WHERE v.id=? AND c.id=?`, ver, f.cmd.VerificationID, key.ID).Error)
	require.NoError(t, f.db.Exec(`INSERT INTO ai.tariff_version
 SELECT ?,side,NULL,?,reference_id,version_no,valid_from,valid_until,currency,fx,multiplier,0.5,'isolated standby'
 FROM ai.tariff_version WHERE id=?`, tariff, ver, f.cmd.PurchaseVersionID).Error)
	require.NoError(t, f.db.Exec("INSERT INTO ai.tariff_item SELECT ?,metric,unit_quantity,rate FROM ai.tariff_item WHERE tariff_version_id=?", tariff, f.cmd.PurchaseVersionID).Error)
	alternate := f.cmd
	alternate.VerificationID, alternate.PurchaseVersionID, alternate.PreviousID = ver, tariff, f.release
	standby, err := f.store.PublishTextRelease(t.Context(), alternate)
	require.NoError(t, err)
	primary := f.cmd
	primary.PreviousID = standby
	f.release, err = f.store.PublishTextRelease(t.Context(), primary)
	require.NoError(t, err)
	return standby, key
}

func poolPolicy(f *releaseFixture, standby uuid.UUID) pg.GatewaySettings {
	return pg.GatewaySettings{ModelID: f.cmd.ModelID, Strategy: "capacity", MaxAttempts: 2, Members: []pg.GatewayMember{
		{MemberReleaseID: f.release, Priority: 0, Preference: 100},
		{MemberReleaseID: standby, Priority: 1, Preference: 100},
	}}
}

func TestGatewayConcurrentSettings(t *testing.T) {
	ctx := t.Context()
	f := newTextRelease(t, true)
	standby, _ := approvedStandby(t, f)
	issued, err := f.store.RegisterConsumer(ctx, pg.RegisterConsumer{
		Name: "settings", OperationKey: uuid.New(), ModelID: f.cmd.ModelID, Budget: 50, Seconds: 600,
	})
	require.NoError(t, err)
	consumer, err := pg.ResolveConsumer(ctx, f.db, issued.Token, f.auth)
	require.NoError(t, err)
	app := consumer.ApplicationID
	routes := []pg.GatewaySettings{
		poolPolicy(f, standby),
		{ModelID: f.cmd.ModelID, Strategy: "priority", MaxAttempts: 1, Members: []pg.GatewayMember{
			{MemberReleaseID: standby, Priority: 3, Preference: 75},
		}},
	}
	limits := []pg.ConfigureProtection{
		{ApplicationID: app, RPMLimit: 20, TrafficClass: "batch"},
		{ApplicationID: app, RPMLimit: 50, TrafficClass: "interactive"},
	}
	// These are independent forms. Either write may win for each form, but
	// a partial combination of fields or an extra configuration is invalid.
	start := make(chan struct{})
	var writes errgroup.Group
	for i := range routes {
		writes.Go(func() error {
			<-start
			_, err := f.store.SaveGatewayPolicy(ctx, routes[i])
			return err
		})
		writes.Go(func() error {
			<-start
			_, err := f.store.SaveProtection(ctx, limits[i], 600)
			return err
		})
	}
	close(start)
	require.NoError(t, writes.Wait())
	current, err := f.store.GatewayDirectory(ctx, f.cmd.ModelID)
	require.NoError(t, err)
	require.Contains(t, routes, pg.GatewaySettings{
		ModelID: current.Service.ModelID, Strategy: current.Service.Strategy,
		MaxAttempts: current.Service.MaxAttempts, Members: current.Members,
	})
	impact, err := f.store.ApplicationProtection(ctx, app)
	require.NoError(t, err)
	require.Contains(t, limits, pg.ConfigureProtection{
		ApplicationID: app, RPMLimit: impact.RPMLimit, TrafficClass: impact.TrafficClass,
	})
	var n int
	require.NoError(t, f.db.Raw("SELECT count(*) FROM ai.gateway_policy WHERE model_id=?", f.cmd.ModelID).Row().Scan(&n))
	require.Equal(t, 1, n)
	require.NoError(t, f.db.Raw("SELECT count(*) FROM ai.gateway_protection WHERE application_id=?", app).Row().Scan(&n))
	require.Equal(t, 1, n)
}

func TestGatewayPoolPolicyAndPermit(t *testing.T) {
	ctx := t.Context()
	f := newTextRelease(t, true)
	standby, key := approvedStandby(t, f)
	cmd := poolPolicy(f, standby)
	bad := cmd
	bad.Members = []pg.GatewayMember{{MemberReleaseID: uuid.New(), Preference: 1}}
	_, err := f.store.SaveGatewayPolicy(ctx, bad)
	require.Error(t, err)
	policy, err := f.store.SaveGatewayPolicy(ctx, cmd)
	require.NoError(t, err)
	again, err := f.store.SaveGatewayPolicy(ctx, cmd)
	require.NoError(t, err)
	require.Equal(t, policy.ModelID, again.ModelID)
	bad = cmd
	bad.Members = []pg.GatewayMember{cmd.Members[0], cmd.Members[0]}
	_, err = f.store.SaveGatewayPolicy(ctx, bad)
	require.ErrorIs(t, err, domain.ErrConflict)
	input := pg.AgentDispatchPlanInput{Actor: f.actor.ID, Scope: f.actor.ScopeID, DispatchID: uuid.New(), IdempotencyKey: uuid.NewString(), InputHash: domain.Digest([]byte("isolation")), ModelKey: f.name, ModelRelease: f.release, InputBytes: 128, ProtocolVersion: 2}
	plan, err := f.store.ResolveAgentDispatchPlan(ctx, input)
	require.NoError(t, err)
	require.Len(t, plan.Candidates, 2)
	require.NotEmpty(t, plan.SnapshotHash)
	var n int64
	require.NoError(t, f.db.Table("ai.attempt").Where("request_id=?", input.DispatchID).Count(&n).Error)
	require.Zero(t, n, "a plan cannot create evidence of execution")
	first := pg.AttemptApproval{RequestID: input.DispatchID, Scope: input.Scope, SnapshotHash: plan.SnapshotHash, Number: 1, LeaseID: uuid.New(), MemberReleaseID: f.release}
	a, err := f.store.ApproveGatewayAttempt(ctx, first)
	require.NoError(t, err)
	replay, err := f.store.ApproveGatewayAttempt(ctx, first)
	require.NoError(t, err)
	require.Equal(t, a.Attempt, replay.Attempt)
	wrong := first
	wrong.MemberReleaseID = standby
	_, err = f.store.ApproveGatewayAttempt(ctx, wrong)
	require.ErrorIs(t, err, domain.ErrConflict)
	second := pg.AttemptApproval{RequestID: input.DispatchID, Scope: input.Scope, SnapshotHash: plan.SnapshotHash, Number: 2, LeaseID: uuid.New(), MemberReleaseID: standby, PreviousAttemptID: a.Attempt}
	_, err = f.store.ApproveGatewayAttempt(ctx, second)
	require.Error(t, err)
	second.PreviousReason = "provider_http_500"
	_, err = f.store.ApproveGatewayAttempt(ctx, second)
	require.Error(t, err)
	second.PreviousReason = "provider_connect_failed"
	b, err := f.store.ApproveGatewayAttempt(ctx, second)
	require.NoError(t, err)
	require.NotEqual(t, a.Attempt, b.Attempt)
	require.Equal(t, key.ID, b.Route.Credential)
	require.NoError(t, f.db.Table("ai.attempt").Where("request_id=?", input.DispatchID).Count(&n).Error)
	require.EqualValues(t, 2, n)
	second.Number = 3
	_, err = f.store.ApproveGatewayAttempt(ctx, second)
	require.Error(t, err)
}

func TestGatewayPoolUnclaimed(t *testing.T) {
	ctx := t.Context()
	f := newTextRelease(t, true)
	input := pg.AgentDispatchPlanInput{Actor: f.actor.ID, Scope: f.actor.ScopeID, DispatchID: uuid.New(), IdempotencyKey: uuid.NewString(), InputHash: domain.Digest([]byte("unclaimed")), ModelKey: f.name, ModelRelease: f.release, InputBytes: 128, ProtocolVersion: 2}
	_, err := f.store.ResolveAgentDispatchPlan(ctx, input)
	require.NoError(t, err)
	report := pg.AgentDispatchSettleInput{Actor: f.actor.ID, Scope: f.actor.ScopeID, DispatchID: input.DispatchID, FreezeID: input.DispatchID, Status: "failed_pre_send", ErrorCode: "no_healthy_channel", UsageSource: "missing"}
	bad := report
	bad.Run = uuid.New()
	_, err = f.store.SettleAgentDispatch(ctx, bad)
	require.ErrorIs(t, err, domain.ErrForbidden)
	next, err := f.store.RecoverStale(ctx, input.DispatchID)
	require.NoError(t, err)
	require.False(t, next.IsZero())
	for range 2 {
		result, err := f.store.SettleAgentDispatch(ctx, report)
		require.NoError(t, err)
		require.Equal(t, "released", result.SettlementStatus)
	}
	var n int64
	require.NoError(t, f.db.Table("ai.money_event").Where("request_id=? AND kind='release'", input.DispatchID).Count(&n).Error)
	require.EqualValues(t, 1, n)
	require.NoError(t, f.db.Table("ai.attempt").Where("request_id=?", input.DispatchID).Count(&n).Error)
	require.Zero(t, n)
}

func TestGatewayPoolGrantReleaseProof(t *testing.T) {
	ctx := t.Context()
	f := newTextRelease(t, true)
	request := func() (pg.AgentDispatchSettleInput, pg.AgentDispatchPlan) {
		input := pg.AgentDispatchPlanInput{Actor: f.actor.ID, Scope: f.actor.ScopeID, DispatchID: uuid.New(), IdempotencyKey: uuid.NewString(), InputHash: domain.Digest([]byte("grant-check")), ModelKey: f.name, ModelRelease: f.release, InputBytes: 128, ProtocolVersion: 2}
		plan, err := f.store.ResolveAgentDispatchPlan(ctx, input)
		require.NoError(t, err)
		return pg.AgentDispatchSettleInput{Actor: f.actor.ID, Scope: f.actor.ScopeID, DispatchID: input.DispatchID, FreezeID: input.DispatchID, Status: "failed_pre_send", ErrorCode: "verify_grant_release", UsageSource: "missing"}, plan
	}
	probe, _ := request()
	check := func(report pg.AgentDispatchSettleInput, status string) {
		t.Helper()
		out, err := f.store.SettleAgentDispatch(ctx, report)
		require.NoError(t, err)
		require.Equal(t, status, out.SettlementStatus)
		if status == "released" {
			require.Equal(t, report.FreezeID, out.ReceiptID)
		}
	}
	check(probe, "pending")
	var n int64
	require.NoError(t, f.db.Table("ai.money_event").Where("request_id=? AND kind='release'", probe.FreezeID).Count(&n).Error)
	require.Zero(t, n)
	original := probe
	original.ErrorCode = "no_healthy_channel"
	check(original, "released")
	for range 2 {
		check(probe, "released")
	}
	bad := probe
	bad.Run = uuid.New()
	_, err := f.store.SettleAgentDispatch(ctx, bad)
	require.ErrorIs(t, err, domain.ErrForbidden)
	bad = probe
	bad.TotalTokens = 1
	_, err = f.store.SettleAgentDispatch(ctx, bad)
	require.ErrorIs(t, err, domain.ErrInvalid)
	require.NoError(t, f.db.Table("ai.money_event").Where("request_id=? AND kind='release'", probe.FreezeID).Count(&n).Error)
	require.EqualValues(t, 1, n)
	claimed, plan := request()
	_, err = f.store.ApproveGatewayAttempt(ctx, pg.AttemptApproval{RequestID: claimed.FreezeID, Scope: claimed.Scope, SnapshotHash: plan.SnapshotHash, Number: 1, LeaseID: uuid.New(), MemberReleaseID: f.release})
	require.NoError(t, err)
	check(claimed, "pending")
	require.NoError(t, f.db.Table("ai.money_event").Where("request_id=? AND kind='release'", claimed.FreezeID).Count(&n).Error)
	require.Zero(t, n)
}

func TestGatewayPoolIndependentReview(t *testing.T) {
	ctx := t.Context()
	f := newTextRelease(t, true)
	key := addPoolCredential(t, f, uuid.NewString())
	cmd := pg.ReviewGatewayMember{OperationKey: uuid.New(), ModelID: f.cmd.ModelID, CredentialID: key.ID, Reason: "接入独立账号"}
	require.NoError(t, f.db.Raw("SELECT route_id FROM ai.model_release WHERE id=?", f.release).Row().Scan(&cmd.RouteID))
	calls := 0
	mac := testProviderKeyMAC(t)
	discover := func(_ context.Context, r domain.Route) ([]string, error) {
		calls++
		require.Equal(t, key.ID, r.Credential)
		require.Equal(t, cmd.RouteID, r.ID)
		require.NotEmpty(t, r.Ciphertext)
		return []string{"gpt-4o"}, nil
	}
	missing, err := f.store.ReviewMember(ctx, cmd, mac, func(context.Context, domain.Route) ([]string, error) { return []string{"other"}, nil })
	require.ErrorIs(t, err, domain.ErrProviderKeyScope)
	require.Equal(t, uuid.Nil, missing.MemberReleaseID)
	changed, err := f.store.ReviewMember(ctx, cmd, mac, func(ctx context.Context, r domain.Route) ([]string, error) {
		require.NoError(t, f.db.WithContext(ctx).Table("ai.channel_credential").Where("id=?", r.Credential).Update("max_concurrency", 2).Error)
		return []string{r.UpstreamModel}, nil
	})
	require.ErrorIs(t, err, domain.ErrConflict)
	require.Equal(t, uuid.Nil, changed.MemberReleaseID)
	out, err := f.store.ReviewMember(ctx, cmd, mac, discover)
	require.NoError(t, err)
	require.NotEqual(t, uuid.Nil, out.MemberReleaseID)
	again, err := f.store.ReviewMember(ctx, cmd, mac, discover)
	require.NoError(t, err)
	require.Equal(t, out.MemberReleaseID, again.MemberReleaseID)
	require.Equal(t, 1, calls)
	var current uuid.UUID
	require.NoError(t, f.db.Raw("SELECT current_release_id FROM ai.logical_model WHERE id=?", f.cmd.ModelID).Row().Scan(&current))
	require.Equal(t, f.release, current, "review must not switch the live release")
	cmd.Reason = "reusing command"
	_, err = f.store.ReviewMember(ctx, cmd, mac, discover)
	require.ErrorIs(t, err, domain.ErrConflict)
	require.Equal(t, 1, calls)
	policy, err := f.store.SaveGatewayPolicy(ctx, poolPolicy(f, out.MemberReleaseID))
	require.NoError(t, err)
	require.Equal(t, f.cmd.ModelID, policy.ModelID)
}

func TestGatewayPoolDrainingPrimary(t *testing.T) {
	ctx := t.Context()
	f := newTextRelease(t, true)
	standby, sibling := approvedStandby(t, f)
	_, err := f.store.SaveGatewayPolicy(ctx, poolPolicy(f, standby))
	require.NoError(t, err)
	require.NoError(t, f.db.Exec("UPDATE ai.channel_credential SET state='draining' WHERE id=(SELECT credential_id FROM ai.model_release WHERE id=?)", f.release).Error)
	directory, err := f.store.GatewayDirectory(ctx, f.cmd.ModelID)
	require.NoError(t, err)
	require.NotNil(t, directory.Service.PreferredPriority)
	require.NotNil(t, directory.Service.AvailablePriority)
	require.Zero(t, *directory.Service.PreferredPriority)
	require.Equal(t, 1, *directory.Service.AvailablePriority)
	require.NotNil(t, directory.Service.LatestVerification)
	require.NotNil(t, directory.Service.EarliestExpiry)
	require.Nil(t, directory.Service.SampleAt)
	require.False(t, directory.Service.SampleFresh)
	input := pg.AgentDispatchPlanInput{Actor: f.actor.ID, Scope: f.actor.ScopeID, DispatchID: uuid.New(), IdempotencyKey: uuid.NewString(), InputHash: domain.Digest([]byte("draining")), ModelKey: f.name, ModelRelease: f.release, InputBytes: 128, ProtocolVersion: 2}
	legacy := input
	legacy.ProtocolVersion = 1
	_, err = f.store.ResolveAgentDispatchPlan(ctx, legacy)
	require.ErrorIs(t, err, domain.ErrUnavailable)
	plan, err := f.store.ResolveAgentDispatchPlan(ctx, input)
	require.NoError(t, err)
	require.Len(t, plan.Candidates, 1)
	require.Equal(t, sibling.ID, plan.Candidates[0].Route.Credential)
	require.Empty(t, plan.Candidates[0].Route.Ciphertext)
	require.Equal(t, f.release, plan.Model.Release.ID)
	require.Equal(t, f.cmd.SaleVersionID, plan.Model.Release.SaleVersionID)
	_, err = f.store.ApproveGatewayAttempt(ctx, pg.AttemptApproval{RequestID: input.DispatchID, Scope: input.Scope, SnapshotHash: plan.SnapshotHash, Number: 1, LeaseID: uuid.New(), MemberReleaseID: f.release})
	require.ErrorIs(t, err, domain.ErrForbidden)
	require.NoError(t, f.db.Table("ai.channel_credential").Where("id=?", sibling.ID).Update("state", "disabled").Error)
	directory, err = f.store.GatewayDirectory(ctx, f.cmd.ModelID)
	require.NoError(t, err)
	require.Nil(t, directory.Service.AvailablePriority)
	_, err = f.store.ApproveGatewayAttempt(ctx, pg.AttemptApproval{RequestID: input.DispatchID, Scope: input.Scope, SnapshotHash: plan.SnapshotHash, Number: 1, LeaseID: uuid.New(), MemberReleaseID: standby})
	require.ErrorIs(t, err, domain.ErrUnavailable)
	input.DispatchID = uuid.New()
	input.IdempotencyKey = uuid.NewString()
	_, err = f.store.ResolveAgentDispatchPlan(ctx, input)
	require.ErrorIs(t, err, domain.ErrUnavailable)
	var holds int
	require.NoError(t, f.db.Raw("SELECT count(*) FROM ai.hold WHERE request_id=?", input.DispatchID).Row().Scan(&holds))
	require.Zero(t, holds)
}

func TestRoutingGroupConsumers(t *testing.T) {
	ctx := t.Context()
	a, b := newRelease(t), newRelease(t)
	g := pg.RoutingGroup{Code: "group/" + uuid.NewString(), Name: "多模型", Enabled: true, Strategy: "priority", Members: []pg.RoutingTarget{{ModelID: a.cmd.ModelID, Weight: 1}, {ModelID: b.cmd.ModelID, Priority: 1, Weight: 1}}}
	_, err := a.store.SaveRoutingGroup(ctx, g, true)
	require.NoError(t, err)
	issued, err := a.store.RegisterConsumer(ctx, pg.RegisterConsumer{Name: "group", OperationKey: uuid.New(), GroupCode: g.Code, Budget: 50, Seconds: 600})
	require.NoError(t, err)
	grant, err := pg.ResolveConsumer(ctx, a.db, issued.Token, a.auth)
	require.NoError(t, err)
	require.Equal(t, g.Code, grant.GroupCode)
	listed, err := a.store.GatewayConsumers(ctx, b.cmd.ModelID)
	require.NoError(t, err)
	require.Len(t, listed, 1)
	require.Equal(t, "active", listed[0].State)
	require.Equal(t, g.Code, listed[0].ModelCode)
	selectModel := func() string {
		m, err := a.store.WithApprovedSDK().ResolveGroup(ctx, grant, uuid.NewString(), g.Code)
		require.NoError(t, err)
		return m
	}
	require.Equal(t, a.name, selectModel())
	g.Members[0].Priority = 2
	_, err = a.store.SaveRoutingGroup(ctx, g, false)
	require.NoError(t, err)
	require.Equal(t, b.name, selectModel())
	g.Strategy = "weighted"
	g.Members[0].Priority = 1
	g.Members[0].Weight = 4
	_, err = a.store.SaveRoutingGroup(ctx, g, false)
	require.NoError(t, err)
	first := 0
	for range 200 {
		if selectModel() == a.name {
			first++
		}
	}
	t.Logf("weighted 4:1, selections A=%d B=%d", first, 200-first)
	require.Greater(t, first, 120)
	require.Less(t, first, 199)
	g.Members = append(g.Members, g.Members[0])
	_, err = a.store.SaveRoutingGroup(ctx, g, false)
	require.ErrorIs(t, err, domain.ErrInvalid)
	g.Pattern = "unknown-" + uuid.NewString()
	g.Members = nil
	_, err = a.store.SaveRoutingGroup(ctx, g, false)
	require.NoError(t, err)
	_, err = a.store.ResolveGroup(ctx, grant, uuid.NewString(), g.Code)
	require.ErrorIs(t, err, domain.ErrUnavailable)
}
