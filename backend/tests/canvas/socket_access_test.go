package canvas_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	canvaspg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	workspacedomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identitypg "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestCanvasSocketAccessBindsTheVerifiedSessionToOneAdmission(t *testing.T) {
	_, owner, team, _ := newTeamLiveFixtures(t)
	ctx, db := t.Context(), canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	loginService, login, actor := canvasAccessFixture(t, db, liveOrigin)
	handler := identityhttp.NewEmailAuthHandler(loginService, liveOrigin, false)
	authorize := canvaswire.WorkspaceProjectSocketAuthority(db, handler)
	request := func(proof string) *http.Request {
		r := httptest.NewRequestWithContext(ctx, http.MethodGet, liveOrigin, nil)
		r.Header.Set("Origin", liveOrigin)
		identityhttp.SetSocketAccessCredentials(r, false, login.AccessToken, proof)
		return r
	}
	r := request(login.CSRFToken)
	admit := func() (canvasapp.AccessAdmission, error) {
		return authorize(ctx, r, owner.doc.ID, owner.doc.ProjectID, owner.actor.ScopeID, login.CSRFToken)
	}
	_, err := admit()
	require.ErrorIs(t, err, canvasapp.ErrNotFound)
	require.NoError(t, db.Exec(`INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source)
 VALUES(?,?,'member','active',now(),'invited')`, team, actor.ID).Error)
	original, expiry, err := handler.AuthenticateSocketAccess(ctx, r, login.CSRFToken)
	require.NoError(t, err)
	check, err := handler.PrepareSocketAccess(ctx, r, login.CSRFToken)
	require.NoError(t, err)
	_, _, err = check(nil)
	require.ErrorIs(t, err, identity.ErrSessionInvalid)
	_, _, err = check(identitypg.NewSocketSession(db))
	require.ErrorIs(t, err, identity.ErrSessionInvalid)
	t.Run("all three identity rows remain locked", func(t *testing.T) {
		tx := db.Begin()
		require.NoError(t, tx.Error)
		defer tx.Rollback()
		rows := identitypg.NewSocketSession(tx)
		verified, deadline, err := check(rows)
		require.NoError(t, err)
		require.Equal(t, original, verified)
		require.Equal(t, expiry, deadline)
		require.NotNil(t, rows.In(tx.WithContext(ctx)))
		require.Nil(t, rows.In(db))
		require.NoError(t, rows.CheckSession(ctx, verified, time.Now))
		require.ErrorIs(t, rows.CheckSession(ctx, verified, func() time.Time { return login.Session.AbsoluteExpiresAt }), identity.ErrSessionInvalid)
		verified.SessionID = uuid.New()
		require.ErrorIs(t, rows.CheckSession(ctx, verified, time.Now), identity.ErrSessionInvalid)
		require.ErrorIs(t, rows.CheckActive(ctx, uuid.New()), identity.ErrForbidden)
		require.NoError(t, db.Exec("SELECT singleton FROM identity.platform_settings WHERE singleton FOR SHARE NOWAIT").Error)
		for _, lock := range []struct {
			sql  string
			args []any
		}{
			{"SELECT singleton FROM identity.platform_settings WHERE singleton FOR UPDATE NOWAIT", nil},
			{`SELECT id FROM identity."user" WHERE id=? FOR UPDATE NOWAIT`, []any{actor.ID}},
			{"SELECT id FROM identity.user_session WHERE id=? FOR UPDATE NOWAIT", []any{actor.SessionID}},
		} {
			var blocked *pgconn.PgError
			require.ErrorAs(t, db.Exec(lock.sql, lock.args...).Error, &blocked)
			require.Equal(t, "55P03", blocked.Code)
		}
		rows.Close()
		require.Nil(t, rows.In(tx))
		require.ErrorIs(t, rows.CheckSession(ctx, original, time.Now), identity.ErrSessionInvalid)
		require.ErrorIs(t, rows.CheckActive(ctx, actor.ID), identity.ErrForbidden)
	})
	t.Run("admission cannot outlive either stored session deadline", func(t *testing.T) {
		for _, kind := range []string{"idle", "absolute"} {
			t.Run(kind, func(t *testing.T) {
				tx := db.Begin()
				require.NoError(t, tx.Error)
				defer tx.Rollback()
				limit := time.Now().UTC().Add(time.Minute).Truncate(time.Microsecond)
				require.True(t, limit.Before(expiry))
				if kind == "idle" {
					require.NoError(t, tx.Exec("UPDATE identity.user_session SET idle_timeout_seconds=60,last_active_at=? WHERE id=?", limit.Add(-time.Minute), actor.SessionID).Error)
				} else {
					require.NoError(t, tx.Exec("UPDATE identity.user_session SET absolute_expires_at=? WHERE id=?", limit, actor.SessionID).Error)
				}
				session := identitypg.NewSocketSession(tx)
				defer session.Close()
				_, deadline, err := check(session)
				require.NoError(t, err)
				require.True(t, deadline.Equal(limit), "credential outlives %s deadline", kind)
			})
		}
	})
	t.Run("credentials are rechecked after preflight", func(t *testing.T) {
		for name, sql := range map[string]string{
			"disabled account": `UPDATE identity."user" SET status='disabled' WHERE id=?`,
			"expired epoch":    `UPDATE identity."user" SET session_epoch=session_epoch+1 WHERE id=?`,
		} {
			t.Run(name, func(t *testing.T) {
				tx := db.Begin()
				require.NoError(t, tx.Error)
				defer tx.Rollback()
				require.NoError(t, tx.Exec(sql, actor.ID).Error)
				_, _, err := check(identitypg.NewSocketSession(tx))
				require.ErrorIs(t, err, identity.ErrSessionInvalid)
			})
		}
	})
	t.Run("origin and both csrf proofs are required", func(t *testing.T) {
		bad := request(login.CSRFToken)
		bad.Header.Set("Origin", "https://other.invalid")
		_, err := handler.PrepareSocketAccess(ctx, bad, login.CSRFToken)
		require.ErrorIs(t, err, identity.ErrForbidden)
		_, err = handler.PrepareSocketAccess(ctx, r, "mismatch")
		require.ErrorIs(t, err, identity.ErrForbidden)
		other := owner.auth.CSRFToken
		_, err = authorize(ctx, request(other), owner.doc.ID, owner.doc.ProjectID, owner.actor.ScopeID, other)
		require.ErrorIs(t, err, identity.ErrSessionInvalid)
	})
	var reads, projectReads atomic.Int32
	countProject := func(query *gorm.DB) {
		sql := strings.ReplaceAll(query.Statement.SQL.String(), `"`, "")
		if strings.Contains(sql, "FROM workspace.project ") {
			projectReads.Add(1)
		}
	}
	require.NoError(t, db.Callback().Query().Before("gorm:after_query").Register("test:canvas-read-project", countProject))
	require.NoError(t, db.Callback().Row().After("gorm:row").Register("test:socket-access", func(query *gorm.DB) {
		countProject(query)
		if strings.Contains(strings.ReplaceAll(query.Statement.SQL.String(), `"`, ""), "identity.user_session") {
			reads.Add(1)
		}
	}))
	access, err := admit()
	require.NoError(t, err)
	require.Equal(t, int32(1), reads.Load())
	require.Equal(t, int32(1), projectReads.Load(), "read the presentation from the locked project")
	require.True(t, access.Writable)
	require.Equal(t, actor.ID, access.Actor.ID)
	require.Equal(t, owner.actor.OrgID, access.Actor.OrgID)
	require.Equal(t, owner.actor.ScopeID, access.Actor.ScopeID)
	require.Len(t, access.Versions, 6)
	var display canvasapp.ProjectPresentation
	require.NoError(t, owner.db.Raw(`SELECT p.initial_canvas_id AS main_canvas_id,p.name,u.display_name AS owner_name
 FROM workspace.project p JOIN identity."user" u ON u.id=p.owner_id WHERE p.id=?`, owner.doc.ProjectID).Scan(&display).Error)
	require.Equal(t, display, access.Presentation)
	var epochs struct{ Team, Member int64 }
	require.NoError(t, owner.db.Raw(`SELECT t.auth_epoch AS team, m.auth_epoch AS member
 FROM workspace.team t JOIN workspace.team_member m ON m.team_id=t.id WHERE t.id=? AND m.user_id=?`, team, actor.ID).Scan(&epochs).Error)
	require.Contains(t, access.Versions, canvasapp.AuthorityVersion{Kind: "scope", Subject: owner.actor.ScopeID, Revision: epochs.Team})
	require.Contains(t, access.Versions, canvasapp.AuthorityVersion{Kind: "membership", Subject: canvasapp.MembershipAuthoritySubject(owner.actor.ScopeID, actor.ID), Revision: epochs.Member})
	var lastActive time.Time
	require.NoError(t, owner.db.Raw("SELECT last_active_at FROM identity.user_session WHERE id=?", actor.SessionID).Row().Scan(&lastActive))
	require.WithinDuration(t, login.Session.LastActiveAt, lastActive, time.Microsecond)
	require.NoError(t, db.Exec("UPDATE workspace.team SET governance_blocked=true WHERE id=?", team).Error)
	access, err = admit()
	require.NoError(t, err)
	require.False(t, access.Writable)
	require.Equal(t, int32(2), reads.Load())
	require.Equal(t, display, access.Presentation)
	require.NoError(t, db.Exec("UPDATE workspace.team_member SET status='removed' WHERE team_id=? AND user_id=?", team, actor.ID).Error)
	_, err = admit()
	require.ErrorIs(t, err, canvasapp.ErrNotFound)
	require.NoError(t, db.Exec("UPDATE identity.user_session SET revoked_at=now() WHERE id=?", actor.SessionID).Error)
	_, err = admit()
	require.ErrorIs(t, err, identity.ErrSessionInvalid)
}

func TestCanvasSocketProjectResolvesLiveTeamOncePerAdmission(t *testing.T) {
	_, member, team, _ := newTeamLiveFixtures(t)
	// Register the counter only on this test's connection pool. The fixture's
	// HTTP router runs a collector using its own GORM callbacks concurrently.
	ctx, db := t.Context(), canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	project, scope := member.doc.ProjectID, member.actor.ScopeID
	actor := member.actor
	// A socket's current personal organization need not own this team.
	actor.OrgID, actor.ScopeID = member.auth.User.OrgID, uuid.Nil
	_, err := scopewire.ProvideProjectContentAccess(db).AuthorizeCanvasInScope(ctx, actor, scope, project, true, identitypg.AccountDisplayNames(db))
	require.ErrorIs(t, err, workspacesource.ErrProjectDependencyUnavailable)
	var sessions atomic.Int32
	require.NoError(t, db.Callback().Row().After("gorm:row").Register("test:canvas-socket-session", func(query *gorm.DB) {
		sql := strings.ReplaceAll(query.Statement.SQL.String(), `"`, "")
		if strings.Contains(sql, "FROM identity.user_session") && strings.HasSuffix(sql, "FOR UPDATE") {
			sessions.Add(1)
		}
	}))
	check := func(requested uuid.UUID, write bool) error {
		return db.Transaction(func(tx *gorm.DB) error {
			facts, err := scopewire.ProvideProjectContentAccess(tx).AuthorizeCanvasInScope(ctx, actor, requested, project, write, identitypg.AccountDisplayNames(tx))
			if err == nil {
				require.Equal(t, member.actor.OrgID, facts.OrgID)
				require.Equal(t, scope, facts.OwnerScopeID)
				require.Equal(t, project, facts.ProjectID)
			}
			return err
		})
	}
	require.NoError(t, check(scope, true))
	require.Equal(t, int32(1), sessions.Load())
	t.Run("all authority rows stay locked until the admission completes", func(t *testing.T) {
		tx := db.Begin()
		require.NoError(t, tx.Error)
		defer tx.Rollback()
		reader := scopewire.ProvideProjectContentAccess(tx.Session(&gorm.Session{DisableNestedTransaction: true}))
		_, err := reader.AuthorizeCanvasInScope(ctx, actor, scope, project, true, identitypg.AccountDisplayNames(tx))
		require.NoError(t, err)
		for _, lock := range []struct {
			sql  string
			args []any
		}{
			{"SELECT id FROM workspace.creation_scope WHERE id=? FOR UPDATE NOWAIT", []any{scope}},
			{"SELECT id FROM workspace.team WHERE id=? FOR UPDATE NOWAIT", []any{team}},
			{"SELECT team_id FROM workspace.team_member WHERE team_id=? AND user_id=? FOR UPDATE NOWAIT", []any{team, actor.ID}},
			{"SELECT id FROM workspace.project WHERE id=? FOR UPDATE NOWAIT", []any{project}},
		} {
			var blocked *pgconn.PgError
			require.ErrorAs(t, db.Exec(lock.sql, lock.args...).Error, &blocked)
			require.Equal(t, "55P03", blocked.Code)
		}
	})
	require.ErrorIs(t, check(uuid.New(), true), workspacesource.ErrScopeNotFound)
	require.NoError(t, db.Exec("UPDATE workspace.team SET governance_blocked=true WHERE id=?", team).Error)
	require.ErrorIs(t, check(scope, true), workspacesource.ErrScopeNotFound)
	require.NoError(t, check(scope, false))
	require.NoError(t, db.Exec("UPDATE workspace.team SET governance_blocked=false WHERE id=?", team).Error)
	require.NoError(t, db.Exec("UPDATE workspace.project SET status='archived',archived_at=now() WHERE id=?", project).Error)
	require.ErrorIs(t, check(scope, true), workspacedomain.ErrProjectStateConflict)
	require.NoError(t, check(scope, false))
	require.NoError(t, db.Exec("UPDATE identity.user_session SET revoked_at=now() WHERE id=?", actor.SessionID).Error)
	require.ErrorIs(t, check(scope, false), identity.ErrSessionInvalid)
}

func TestCanvasSocketAdmissionChecksRegistrationAlongsideLiveVersions(t *testing.T) {
	db, lifecycle := independentCanvasLifecycle(t)
	req := registration()
	_, err := lifecycle.Client.RegisterProject(t.Context(), req)
	require.NoError(t, err)
	actor := identity.Principal{ID: uuid.New(), OrgID: uuid.MustParse(req.OrgId), ScopeID: uuid.MustParse(req.ScopeId)}
	proof := canvasapp.AccessAdmission{
		Actor: actor, ProjectID: uuid.MustParse(req.ProjectId), Writable: true,
		ExpiresAt:    time.Now().Add(time.Minute),
		Versions:     []canvasapp.AuthorityVersion{{Kind: "account", Subject: actor.ID, Revision: 1}},
		Presentation: canvasapp.ProjectPresentation{MainCanvasID: uuid.MustParse(req.CanvasId)},
	}
	check := func(a canvasapp.AccessAdmission) error {
		ctx := canvasapp.WithAccessAdmission(t.Context(), a)
		return db.Transaction(func(tx *gorm.DB) error {
			return canvaspg.IndependentProjectAccess(tx).AuthorizeProject(ctx, a.Actor, a.ProjectID, true)
		})
	}
	require.NoError(t, check(proof))
	other := proof
	other.Actor.ScopeID = uuid.New()
	require.ErrorIs(t, check(other), canvasapp.ErrNotFound)
	other = proof
	other.Presentation.MainCanvasID = uuid.New()
	require.ErrorIs(t, check(other), canvasapp.ErrNotFound)
	other.ExpiresAt = time.Now().Add(-time.Second)
	require.ErrorIs(t, check(other), identity.ErrForbidden)
	proof.Writable = false
	require.ErrorIs(t, check(proof), identity.ErrForbidden)
}
