package identity_test

import (
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"

	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"

	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"

	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
)

func TestTeamCreationAndMemberProjection(t *testing.T) {
	tx := existingIdentityTransaction(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	_, admin := verifiedTestActor(t, tx, "team-admin@example.invalid", now)
	_, member := verifiedTestActor(t, tx, "team-member@example.invalid", now)
	_, outsider := verifiedTestActor(t, tx, "team-outsider@example.invalid", now)
	store := pgworkspace.NewTeamStore(tx, func(tx *gorm.DB) workspace.TeamActorAccess {
		return pgidentity.NewTeamActorStore(tx, completionProtector(t))
	})
	teams := workspace.NewTeams(store, func() time.Time { return now })
	key := uuid.New()
	if err := tx.Exec(`UPDATE identity.platform_settings SET team_creation_enabled=false WHERE singleton`).Error; err != nil {
		t.Fatal(err)
	}
	if directory, err := teams.Spaces(t.Context(), admin); err != nil || directory.TeamCreationEnabled {
		t.Fatalf("closed policy not reflected in directory: %v", err)
	}
	if _, err := teams.Create(t.Context(), admin, key, "Creative team"); !errors.Is(err, workspace.ErrTeamCreationClosed) {
		t.Fatalf("closed team creation accepted: %v", err)
	}
	if err := tx.Exec(`UPDATE identity.platform_settings SET team_creation_enabled=true WHERE singleton`).Error; err != nil {
		t.Fatal(err)
	}
	team, err := teams.Create(t.Context(), admin, key, "Creative team")
	if err != nil {
		t.Fatal(err)
	}
	if team.ActorRole != "team_owner" {
		t.Fatalf("creator role %q", team.ActorRole)
	}
	spaces, err := teams.Spaces(t.Context(), admin)
	if err != nil || !spaces.TeamCreationEnabled || len(spaces.Items) != 2 {
		t.Fatal("personal and team spaces not available", err)
	}
	for _, space := range spaces.Items {
		if !space.Writable {
			t.Fatal("active creator space unexpectedly read-only")
		}
	}
	replay, err := teams.Create(t.Context(), admin, key, "Creative team")
	if err != nil || replay.ID != team.ID {
		t.Fatal("team retry duplicated creation", err)
	}
	if _, err := teams.Create(t.Context(), admin, key, "Different team"); !errors.Is(err, workspacesource.ErrIdempotencyConflict) {
		t.Fatalf("key reused with new request: %v", err)
	}
	if err := tx.Exec(`INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,'member','active',?,'invited')`, team.ID, member.ID, now).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := teams.Read(t.Context(), outsider, team.ID); !errors.Is(err, workspacesource.ErrScopeNotFound) {
		t.Fatalf("outsider can read team: %v", err)
	}
	public, err := teams.Members(t.Context(), member, team.ID)
	if err != nil || len(public) != 2 {
		t.Fatal("missing team directory", err)
	}
	for _, m := range public {
		if m.Email != nil || m.Status != nil || m.Revision != nil {
			t.Fatal("ordinary member received governance fields")
		}
	}
	private, err := teams.Members(t.Context(), admin, team.ID)
	if err != nil || len(private) != 2 || private[0].Email == nil {
		t.Fatal("administrator directory missing required fields", err)
	}
	for i := 1; i < 5; i++ {
		if _, err := teams.Create(t.Context(), admin, uuid.New(), "Another team"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := teams.Create(t.Context(), admin, uuid.New(), "Sixth team"); !errors.Is(err, workspace.ErrTeamCapacity) {
		t.Fatalf("creation limit not enforced: %v", err)
	}
	var count int64
	if err := tx.Raw(`SELECT count(*) FROM workspace.team WHERE created_by=?`, admin.ID).Scan(&count).Error; err != nil || count != 5 {
		t.Fatal("partial or excess team creation", err)
	}
}

func TestTeamMembershipRevokesOnlyOneTeam(t *testing.T) {
	tx := existingIdentityTransaction(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	_, admin := verifiedTestActor(t, tx, "team-control@example.invalid", now)
	_, member := verifiedTestActor(t, tx, "team-controlled@example.invalid", now)
	if err := tx.Exec(`UPDATE identity.platform_settings SET team_creation_enabled=true WHERE singleton`).Error; err != nil {
		t.Fatal(err)
	}
	svc := workspace.NewTeams(pgworkspace.NewTeamStore(tx, func(tx *gorm.DB) workspace.TeamActorAccess {
		return pgidentity.NewTeamActorStore(tx, completionProtector(t))
	}), func() time.Time { return now })
	a, err := svc.Create(t.Context(), admin, uuid.New(), "Team Alpha")
	if err != nil {
		t.Fatal(err)
	}
	b, err := svc.Create(t.Context(), admin, uuid.New(), "Team Bravo")
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []uuid.UUID{a.ID, b.ID} {
		if err := tx.Exec(`INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,'member','active',?,'invited')`, id, member.ID, now).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := svc.ChangeRole(t.Context(), admin, b.ID, member.ID, 1, "team_admin", "Promote team administrator"); !errors.Is(err, identity.ErrReauthenticationRequired) {
		t.Fatal("role change skipped recent password proof", err)
	}
	if err := tx.Exec(`UPDATE identity.user_session SET reauth_at=?,reauth_epoch=? WHERE id=?`, now, admin.CredentialEpoch, admin.SessionID).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.ChangeRole(t.Context(), admin, b.ID, member.ID, 1, "team_admin", "Promote team administrator"); err != nil {
		t.Fatal(err)
	}
	if err := svc.Leave(t.Context(), admin, b.ID, 1); !errors.Is(err, workspace.ErrLastTeamAdministrator) {
		t.Fatal("appointing an administrator cannot transfer ownership", err)
	}
	if err := svc.ChangeMember(t.Context(), member, a.ID, admin.ID, 1, "remove", "Attempt by ordinary member"); !errors.Is(err, workspace.ErrTeamForbidden) {
		t.Fatalf("member escalated governance: %v", err)
	}
	if err := svc.ChangeMember(t.Context(), admin, a.ID, member.ID, 1, "suspend", "Access temporarily suspended"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Read(t.Context(), member, a.ID); !errors.Is(err, workspacesource.ErrScopeNotFound) {
		t.Fatalf("suspended member still has access: %v", err)
	}
	if _, err := svc.Read(t.Context(), member, b.ID); err != nil {
		t.Fatal("suspension affected another team", err)
	}
	if err := svc.Leave(t.Context(), admin, a.ID, 1); !errors.Is(err, workspace.ErrLastTeamAdministrator) {
		t.Fatalf("last administrator abandoned team: %v", err)
	}
	if err := svc.ChangeMember(t.Context(), admin, a.ID, member.ID, 1, "restore", "Restore team membership"); !errors.Is(err, workspace.ErrTeamRevisionConflict) {
		t.Fatal("stale member update accepted", err)
	}
	if err := svc.ChangeMember(t.Context(), admin, a.ID, member.ID, 2, "remove", "Remove team membership"); err != nil {
		t.Fatal(err)
	}
	if err := svc.ChangeMember(t.Context(), admin, a.ID, member.ID, 3, "restore", "Restore removed membership"); !errors.Is(err, workspace.ErrTeamStateConflict) {
		t.Fatal("removed member resurrected without invitation", err)
	}
}

func TestTeamFixedRolesAndViewerRevocation(t *testing.T) {
	tx, gov, owner, now := governanceFixture(t)
	_, admin := verifiedTestActor(t, tx, "fixed-admin@example.invalid", now)
	_, viewer := verifiedTestActor(t, tx, "fixed-viewer@example.invalid", now)
	if err := tx.Exec("UPDATE identity.platform_settings SET team_creation_enabled=true WHERE singleton").Error; err != nil {
		t.Fatal(err)
	}
	teams := workspace.NewTeams(pgworkspace.NewTeamStore(tx, func(tx *gorm.DB) workspace.TeamActorAccess {
		return pgidentity.NewTeamActorStore(tx, completionProtector(t))
	}), func() time.Time { return now })
	team, err := teams.Create(t.Context(), owner, uuid.New(), "Fixed roles")
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.Exec("INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,'team_admin','active',?,'invited'),(?,?,'member','active',?,'invited')", team.ID, admin.ID, now, team.ID, viewer.ID, now).Error; err != nil {
		t.Fatal(err)
	}
	if err := tx.Exec("UPDATE identity.user_session SET reauth_at=?,reauth_epoch=? WHERE id=?", now, admin.CredentialEpoch, admin.SessionID).Error; err != nil {
		t.Fatal(err)
	}
	if err := teams.ChangeRole(t.Context(), admin, team.ID, viewer.ID, 1, "team_admin", "escalation denied"); !errors.Is(err, workspace.ErrTeamForbidden) {
		t.Fatalf("admin promoted member: %v", err)
	}
	if err := teams.ChangeMember(t.Context(), admin, team.ID, owner.ID, 1, "suspend", "attempt owner suspension"); !errors.Is(err, workspace.ErrTeamForbidden) {
		t.Fatalf("admin suspended owner: %v", err)
	}
	if err := teams.Archive(t.Context(), admin, team.ID, 1, "attempt team archive"); !errors.Is(err, workspace.ErrTeamForbidden) {
		t.Fatalf("admin archived team: %v", err)
	}
	if _, err := gov.CreateTeamInvitation(t.Context(), admin, uuid.New(), team.ID, "invite-role@example.invalid", "team_admin"); !errors.Is(err, identity.ErrForbidden) {
		t.Fatalf("admin invited admin: %v", err)
	}
	if err := teams.ChangeRole(t.Context(), admin, team.ID, viewer.ID, 1, "viewer", "review without editing"); err != nil {
		t.Fatal(err)
	}
	spaces, err := teams.Spaces(t.Context(), viewer)
	if err != nil || len(spaces.Items) != 2 {
		t.Fatal("missing viewer directory", err)
	}
	for _, space := range spaces.Items {
		if space.Kind == "team" && (space.Writable || space.Role != "viewer") {
			t.Fatalf("invalid access: %+v", space)
		}
		if space.Kind == "personal" && !space.Writable {
			t.Fatal("viewer lost personal access")
		}
	}
	if _, err := teams.Rename(t.Context(), viewer, team.ID, 2, "Not allowed"); !errors.Is(err, workspace.ErrTeamForbidden) {
		t.Fatalf("viewer renamed team: %v", err)
	}
	if _, err := gov.CreateTeamInvitation(t.Context(), admin, uuid.New(), team.ID, "readonly-invite@example.invalid", "viewer"); err != nil {
		t.Fatal(err)
	}
	if err := teams.ChangeRole(t.Context(), owner, team.ID, viewer.ID, 2, "team_owner", "bypass transfer"); !errors.Is(err, workspace.ErrInvalidTeam) {
		t.Fatalf("owner changed by role selection: %v", err)
	}
}
