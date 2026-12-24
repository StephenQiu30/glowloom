package identity_test

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	workspacehttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/http"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestGovernanceBatchHTTP(t *testing.T) {
	tx, svc, admin, now := governanceFixture(t)
	clock := func() time.Time { return now }
	ctx := t.Context()
	protector := completionProtector(t)
	auth := identity.NewEmailAuth(pgidentity.NewStore(tx), protector, identity.EmailPolicy{TermsVersion: "test", SourceHourlyLimit: 100, GlobalHourlyLimit: 1000}, clock)
	const password = "long password for tests"
	login, err := auth.Login(ctx, "governance-admin@example.invalid", password, true)
	require.NoError(t, err)
	router := gin.New()
	h := identityhttp.NewEmailAuthHandler(auth, "http://localhost:3200", false)
	protected := router.Group("/api", h.RequireSession())
	directory := identityhttp.NewPlatformDirectoryHandler(identity.NewPlatformDirectory(pgidentity.NewPlatformDirectoryStore(tx), protector, clock))
	identityhttp.NewGovernanceHandler(svc).RegisterBatch(protected, h, directory)
	store := pgworkspace.NewTeamStore(tx, func(tx *gorm.DB) workspace.TeamActorAccess { return pgidentity.NewTeamActorStore(tx, protector) })
	platform := workspace.NewPlatformTeams(store, protector, clock)
	workspacehttp.NewPlatformTeamHandler(platform).RegisterBatch(protected, h)
	_, owner := verifiedTestActor(t, tx, "batch-owner@example.invalid", now)
	member, err := auth.Login(ctx, "batch-owner@example.invalid", password, true)
	require.NoError(t, err)
	require.NoError(t, tx.Exec("UPDATE identity.platform_settings SET team_creation_enabled=true").Error)
	teams := workspace.NewTeams(store, clock)
	var accounts, groups []identity.BatchTarget
	for _, name := range []string{"first", "second"} {
		_, u := verifiedTestActor(t, tx, name+"@example.invalid", now)
		require.NoError(t, tx.Exec(`UPDATE identity."user" SET revision=1 WHERE id=?`, u.ID).Error)
		accounts = append(accounts, identity.BatchTarget{ID: u.ID, Revision: 1, RequestID: uuid.New()})
		team, e := teams.Create(ctx, owner, uuid.New(), "batch "+name)
		require.NoError(t, e)
		groups = append(groups, identity.BatchTarget{ID: team.ID, Revision: 1})
	}
	accounts, err = identity.LockOrder(accounts)
	require.NoError(t, err)
	groups, err = identity.LockOrder(groups)
	require.NoError(t, err)
	post := func(session identity.AuthResult, path string, in identityhttp.BatchRequest, want int) {
		t.Helper()
		w := finalAuthRequest(t, router, "/api/platform/"+path, "127.0.0.1:3200", "", in, session)
		require.Equal(t, want, w.Code, "%s %s: %s", path, in.Action, w.Body.String())
		if want == 200 {
			var page struct {
				Items []struct {
					ID      uuid.UUID
					Actions []string `json:"batch_actions"`
				}
			}
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &page))
			actions := map[uuid.UUID][]string{}
			for _, item := range page.Items {
				actions[item.ID] = item.Actions
			}
			for _, target := range in.Targets {
				require.Contains(t, actions[target.ID], map[string]string{"disable": "enable", "suspend": "restore"}[in.Action])
			}
		}
	}
	audit := func(action string, want int64) {
		t.Helper()
		var n int64
		require.NoError(t, tx.Table("identity.security_event").Where("actor_id=? AND action=?", admin.ID, action).Count(&n).Error)
		require.Equal(t, want, n, action)
	}
	user := identityhttp.BatchRequest{Targets: accounts, Action: "disable"}
	noCSRF := login
	noCSRF.CSRFToken = ""
	post(noCSRF, "users/batch", user, 403)
	post(member, "users/batch", user, 403)
	post(login, "users/batch", identityhttp.BatchRequest{Action: "disable", Targets: []identity.BatchTarget{accounts[0], accounts[0]}}, 422)
	post(login, "users/batch", identityhttp.BatchRequest{Action: "delete", Targets: []identity.BatchTarget{{ID: admin.ID, Revision: 1, RequestID: uuid.New()}}}, 422)
	accounts[1].Revision = 99
	post(login, "users/batch", user, 409)
	audit("account.disable", 0)
	post(login, "users/batch-receipts", user, 404)
	accounts[1].Revision = 1
	post(login, "users/batch?limit=20", user, 200)
	post(login, "users/batch", user, 204)
	post(login, "users/batch-receipts", user, 204)
	audit("account.disable", 2)
	user.Action = "enable"
	post(login, "users/batch-receipts", user, 404)
	user.Password = "wrong password"
	user.Reason = "batch approval"
	post(login, "users/batch", user, 401)
	audit("account.enable", 0)
	for _, action := range []string{"enable", "revoke_sessions", "delete"} {
		user.Action = action
		user.Password = password
		if action == "delete" {
			user.Password = ""
			user.Reason = ""
		}
		for i := range accounts {
			accounts[i].RequestID = uuid.New()
			var revision int64
			require.NoError(t, tx.Raw(`SELECT revision FROM identity."user" WHERE id=?`, accounts[i].ID).Scan(&revision).Error)
			accounts[i].Revision = revision
		}
		post(login, "users/batch", user, 204)
		audit("account."+action, 2)
	}
	team := identityhttp.BatchRequest{Targets: groups, Action: "suspend", Password: password, Reason: "batch approval"}
	post(member, "teams/batch", team, 403)
	team.Password = "incorrect"
	post(login, "teams/batch", team, 401)
	team.Password = password
	groups[1].Revision = 99
	post(login, "teams/batch", team, 409)
	audit("team.platform_suspended", 0)
	groups[1].Revision = 1
	post(login, "teams/batch?limit=20", team, 200)
	audit("team.platform_suspended", 2)
	post(login, "teams/batch", team, 409)
	team.Action = "restore"
	for i := range groups {
		groups[i].Revision++
	}
	post(login, "teams/batch", team, 204)
	audit("team.platform_restored", 2)
	for _, target := range groups {
		row, e := platform.Read(ctx, admin, target.ID)
		require.NoError(t, e)
		require.Equal(t, "active", row.Status)
	}
}
