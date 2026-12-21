package identity_test

import (
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
)

type frozenTeam struct {
	db                   *gorm.DB
	gov                  *identity.Governance
	admin, owner, member identity.Principal
	auth                 *identity.Auth
	team                 workspace.Team
	now                  time.Time
}

func (f frozenTeam) exec(t *testing.T, sql string, args ...any) {
	t.Helper()
	if err := f.db.Exec(sql, args...).Error; err != nil {
		t.Fatal(err)
	}
}

func freezeLimitedTeam(t *testing.T, archive bool) frozenTeam {
	t.Helper()
	tx, svc, admin, now := governanceFixture(t)
	auth, owner := verifiedTestActor(t, tx, "owner-recovery@example.invalid", now)
	_, member := verifiedTestActor(t, tx, "limited-recovery@example.invalid", now)
	f := frozenTeam{tx, svc, admin, owner, member, auth, workspace.Team{}, now}
	f.exec(t, `UPDATE identity."user" SET revision=1 WHERE id=?`, owner.ID)
	f.exec(t, `UPDATE identity.platform_settings SET team_creation_enabled=true`)
	teams := workspace.NewTeams(pgworkspace.NewTeamStore(tx, func(tx *gorm.DB) workspace.TeamActorAccess {
		return pgidentity.NewTeamActorStore(tx, completionProtector(t))
	}).WithCredits(func(tx *gorm.DB) workspace.TeamCreditBook { return pggateway.NewTeamCreditBook(tx) }), func() time.Time { return now })
	team, err := teams.Create(t.Context(), owner, uuid.New(), "受限成员接管")
	if err != nil {
		t.Fatal(err)
	}
	f.team = team
	f.exec(t, `INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,'member','active',?,'invited')`, team.ID, member.ID, now)
	f.exec(t, `UPDATE identity.user_session SET reauth_at=?,reauth_epoch=? WHERE id=?`, now, owner.CredentialEpoch, owner.SessionID)
	var original identity.AuthorityProposal
	if !archive {
		original, err = svc.ProposeTransfer(t.Context(), owner, team.ID, member.ID, team.Revision, "冻结前发起的普通交接")
		if err != nil {
			t.Fatal(err)
		}
	}
	limit := int64(80)
	for _, change := range []billing.CreditChange{
		{Action: "set", Amount: &limit}, {Action: "pause", Revision: 1},
	} {
		change.ActorID, change.CommandID, change.MemberRevision, change.Reason = member.ID, uuid.New(), 1, "接管前已限制消费"
		if err := teams.ChangeCredit(t.Context(), owner, team.ID, change); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := svc.ProposeTakeover(t.Context(), admin, team.ID, member.ID, team.Revision, "未冻结不能接管"); !errors.Is(err, workspace.ErrTeamStateConflict) {
		t.Fatalf("takeover without freeze: %v", err)
	}
	if archive {
		if err := teams.Archive(t.Context(), owner, team.ID, team.Revision, "保留归档状态测试"); err != nil {
			t.Fatal(err)
		}
	}
	before := f.noticeCount(t)
	if err := svc.Disable(t.Context(), admin, owner.ID, 1, "所有者账号紧急停用"); err != nil {
		t.Fatal(err)
	}
	if f.noticeCount(t) != before+1 {
		t.Fatal("missing freeze notification")
	}
	if !archive {
		f.assertCancelled(t, original.ID)
	}
	f.exec(t, `UPDATE identity.user_session SET reauth_at=?,reauth_epoch=? WHERE id=?`, now, member.CredentialEpoch, member.SessionID)
	return f
}

func (f frozenTeam) noticeCount(t *testing.T) int {
	t.Helper()
	var n int
	if err := f.db.Raw(`SELECT count(*) FROM identity.mail_delivery WHERE recipient='limited-recovery@example.invalid' AND template='team_governance' AND encrypted_payload IS NOT NULL`).Row().Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func (f frozenTeam) assertCancelled(t *testing.T, id uuid.UUID) {
	t.Helper()
	var state string
	if err := f.db.Raw(`SELECT status FROM identity.authority_proposal WHERE id=?`, id).Row().Scan(&state); err != nil || state != "cancelled" {
		t.Fatal("obsolete transfer blocks recovery", state, err)
	}
}

func (f frozenTeam) assertPolicy(t *testing.T, owner uuid.UUID, blocked, limited bool, status string) {
	t.Helper()
	var state struct {
		Owner      uuid.UUID
		Blocked    bool
		Status     string
		OwnerCount int
	}
	if err := f.db.Raw(`SELECT m.user_id AS owner, t.governance_blocked AS blocked,t.status,count(*) OVER () AS owner_count
		FROM workspace.team t JOIN workspace.team_member m ON m.team_id=t.id
		WHERE t.id=? AND m.role='team_owner' AND m.status='active'`, f.team.ID).Scan(&state).Error; err != nil || state.Owner != owner || state.OwnerCount != 1 || state.Blocked != blocked || state.Status != status {
		t.Fatalf("owner or team state: %+v, %v", state, err)
	}
	credit, _, err := pggateway.ReadMemberCredit(f.db, f.team.ScopeID, f.member.ID)
	if err != nil || credit.Paused != limited || (credit.Ceiling != nil) != limited ||
		limited && (*credit.Ceiling != 80 || credit.Revision != 2) || !limited && credit.Revision != 4 {
		t.Fatalf("policy: %+v, %v", credit, err)
	}
}

func TestGovernanceTakeoverClearsOnlyAtConfirmedHandover(t *testing.T) {
	f := freezeLimitedTeam(t, false)
	// Keep the original settlement on the member, including after becoming owner.
	model, request := uuid.New(), uuid.New()
	f.exec(t, `INSERT INTO ai.model(id,name,document) VALUES (?,'recovery-fixture','{}')`, model)
	f.exec(t, `INSERT INTO ai.request(id,scope_id,actor_id,origin,idempotency_key,input_hash,model_id,contract,stream,deadline,state)
		VALUES(?,?,?,'test','recovery',repeat('a',64),?,'{}',false,now(),'settled')`, request, f.team.ScopeID, f.member.ID, model)
	f.exec(t, `INSERT INTO ai.money_event(id,scope_id,actor_id,request_id,event_key,kind,available_delta,held_delta,spent_delta,source_hash)
		VALUES(gen_random_uuid(),?,?,?,'recovery-hold','freeze',-37,37,0,repeat('a',64)),
		      (gen_random_uuid(),?,?,?,'recovery-settle','settle',0,-37,37,repeat('b',64))`, f.team.ScopeID, f.member.ID, request, f.team.ScopeID, f.member.ID, request)
	f.exec(t, `UPDATE ai.account SET available=963 WHERE scope_id=?`, f.team.ScopeID)
	propose := func() identity.AuthorityProposal {
		t.Helper()
		p, err := f.gov.ProposeTakeover(t.Context(), f.admin, f.team.ID, f.member.ID, 2, "平台已核实接管申请")
		if err != nil {
			t.Fatal(err)
		}
		f.assertPolicy(t, f.owner.ID, true, true, "active")
		return p
	}
	p := propose()
	if err := f.gov.DeclineProposal(t.Context(), f.member, p.ID, 1); err != nil {
		t.Fatal(err)
	}
	p = propose()
	page, err := f.gov.ListProposals(t.Context(), f.admin, &f.team.ID, "platform_team", identity.GovernanceFilter{Status: "pending"})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != p.ID {
		t.Fatal("platform takeover listing", page, err)
	}
	if _, err := f.gov.ListProposals(t.Context(), f.member, &f.team.ID, "platform_team", identity.GovernanceFilter{Status: "pending"}); !errors.Is(err, identity.ErrForbidden) {
		t.Fatal("member takeover listing", err)
	}
	if err := f.gov.CancelProposal(t.Context(), f.admin, p.ID, 1, "不可从授权入口撤销"); !errors.Is(err, identity.ErrForbidden) {
		t.Fatal("grant withdrawal bypass", err)
	}
	if err := f.gov.CancelTakeover(t.Context(), f.admin, uuid.New(), p.ID, 1, "不可从其他团队撤销"); !errors.Is(err, identity.ErrForbidden) {
		t.Fatal("cross-team withdrawal", err)
	}
	if err := f.gov.CancelTakeover(t.Context(), f.admin, f.team.ID, p.ID, 1, "撤销本次接管提议"); err != nil {
		t.Fatal(err)
	}
	p = propose()
	f.exec(t, `UPDATE identity.authority_proposal SET expires_at=? WHERE id=?`, f.now, p.ID)
	if err := f.gov.AcceptProposal(t.Context(), f.member, p.ID, 1); !errors.Is(err, identity.ErrGovernanceConflict) {
		t.Fatal("expired", err)
	}
	p = propose()
	if err := f.gov.AcceptProposal(t.Context(), f.admin, p.ID, 1); !errors.Is(err, identity.ErrForbidden) {
		t.Fatal("self-approval", err)
	}
	// Fail the final audit write after changing both restrictions and owner.
	f.exec(t, `ALTER TABLE identity.security_event ADD CONSTRAINT takeover_rollback CHECK(action<>'authority.accepted') NOT VALID`)
	if err := f.gov.AcceptProposal(t.Context(), f.member, p.ID, 1); err == nil {
		t.Fatal("audit failure accepted")
	}
	f.assertPolicy(t, f.owner.ID, true, true, "active")
	f.exec(t, `ALTER TABLE identity.security_event DROP CONSTRAINT takeover_rollback`)
	if err := f.gov.AcceptProposal(t.Context(), f.member, p.ID, 1); err != nil {
		t.Fatal(err)
	}
	if err := f.gov.AcceptProposal(t.Context(), f.member, p.ID, 1); !errors.Is(err, domain.ErrRevisionConflict) {
		t.Fatal("replayed", err)
	}
	f.assertPolicy(t, f.member.ID, false, false, "active")
	credit, writable, err := pggateway.ReadMemberCredit(f.db, f.team.ScopeID, f.member.ID)
	if err != nil || !writable || credit.Spent != 37 || credit.Held != 0 {
		t.Fatalf("usage: %+v %v", credit, err)
	}
	var count int
	if err := f.db.Raw(`SELECT count(*) FROM identity.security_event WHERE team_id=? AND actor_id=? AND target_user_id=? AND action='member.credit_takeover' AND reason=?
		AND safe_diff->>'proposal_id'=? AND safe_diff->>'previous_ceiling'='80' AND safe_diff->>'ceiling'='unlimited'
		AND safe_diff->>'previous_paused'='true' AND safe_diff->>'paused'='false'`, f.team.ID, f.admin.ID, f.member.ID, p.Reason, p.ID.String()).Scan(&count).Error; err != nil || count != 1 {
		t.Fatal("expected one correlated policy audit", count, err)
	}
	var available int64
	if err := f.db.Raw("SELECT available FROM ai.account WHERE scope_id=?", f.team.ScopeID).Scan(&available).Error; err != nil || available != 963 {
		t.Fatal("balance changed", available, err)
	}
}

func TestGovernanceTakeoverReinstatedOwnerConfirmsBeforeUnfreeze(t *testing.T) {
	f := freezeLimitedTeam(t, true)
	// An imported policy on the original owner must not be mistaken for a
	// restriction on a newly appointed owner.
	book := pggateway.NewTeamCreditBook(f.db)
	limit := int64(100)
	if _, _, _, err := book.Change(f.team.ScopeID, billing.CreditChange{
		CommandID: uuid.New(), OperatorID: f.admin.ID, ActorID: f.owner.ID,
		Action: "set", Amount: &limit, Reason: "复任前已有的历史限额",
	}); err != nil {
		t.Fatal(err)
	}
	initial, err := f.gov.ProposeTakeover(t.Context(), f.admin, f.team.ID, f.member.ID, 3, "复核冻结时的候选人")
	if err != nil {
		t.Fatal(err)
	}
	notices := f.noticeCount(t)
	if err := f.gov.Enable(t.Context(), f.admin, f.owner.ID, 2, "复核后启用在任所有者"); err != nil {
		t.Fatal(err)
	}
	f.assertPolicy(t, f.owner.ID, true, true, "archived")
	f.assertCancelled(t, initial.ID)
	if f.noticeCount(t) != notices {
		t.Fatal("enabling account must not announce recovery")
	}
	p, err := f.gov.ProposeTakeover(t.Context(), f.admin, f.team.ID, f.owner.ID, 4, "平台复核原所有者继续负责")
	if err != nil {
		t.Fatal(err)
	}
	f.assertPolicy(t, f.owner.ID, true, true, "archived")
	login, err := f.auth.Login(t.Context(), "owner-recovery@example.invalid", "long password for tests", false)
	if err != nil {
		t.Fatal(err)
	}
	owner := identity.Principal{ID: login.User.ID, SessionID: login.Session.ID, CredentialEpoch: login.User.SessionEpoch, PlatformRole: login.User.PlatformRole, PlatformEpoch: login.User.PlatformEpoch}
	f.exec(t, `UPDATE identity.user_session SET reauth_at=?,reauth_epoch=? WHERE id=?`, f.now, owner.CredentialEpoch, owner.SessionID)
	if err := f.gov.AcceptProposal(t.Context(), owner, p.ID, 1); err != nil {
		t.Fatal(err)
	}
	f.assertPolicy(t, owner.ID, false, true, "archived")
	policy, err := book.OwnerPolicy(f.team.ScopeID, owner.ID)
	if err != nil || policy.Revision != 1 || policy.Ceiling == nil || *policy.Ceiling != limit {
		t.Fatal("reinstatement changed the incumbent policy", policy, err)
	}
	if f.noticeCount(t) != notices+1 {
		t.Fatal("missing recovery notification")
	}
}
