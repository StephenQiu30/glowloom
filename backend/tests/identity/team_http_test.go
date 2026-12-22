package identity_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	workspacehttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/http"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/credentialproof"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestTeamHTTPCurrentIdentityAndProjection(t *testing.T) {
	tx := existingIdentityTransaction(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	auth, _ := verifiedTestActor(t, tx, "team-http@example.invalid", now)
	if err := tx.Exec(`UPDATE identity.platform_settings SET team_creation_enabled=true WHERE singleton`).Error; err != nil {
		t.Fatal(err)
	}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	h := identityhttp.NewEmailAuthHandler(auth, "http://localhost:3200", false)
	h.Register(r.Group("/api"))
	store := pgworkspace.NewTeamStore(tx, func(tx *gorm.DB) workspace.TeamActorAccess {
		return pgidentity.NewTeamActorStore(tx, completionProtector(t))
	})
	teams := workspace.NewTeams(store, func() time.Time { return now })
	key, err := credentialproof.New("test", []byte(strings.Repeat("h", 32)), []byte(strings.Repeat("e", 32)))
	if err != nil {
		t.Fatal(err)
	}
	directory := workspace.NewTeamDirectory(store, key, func() time.Time { return now })
	workspacehttp.NewTeamHandler(teams, directory).Register(r.Group("/api", h.RequireSession()))
	var cookie *http.Cookie
	csrf := ""
	call := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://localhost:3200")
		req.Header.Set("Idempotency-Key", uuid.NewString())
		req.Header.Set("X-CSRF-Token", csrf)
		if cookie != nil {
			req.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	w := call("POST", "/api/sessions", `{"email":"team-http@example.invalid","password":"long password for tests"}`)
	if w.Code != 201 {
		t.Fatal(w.Code)
	}
	cookie = w.Result().Cookies()[0]
	var session identityhttp.EmailSessionView
	if err := json.Unmarshal(w.Body.Bytes(), &session); err != nil {
		t.Fatal(err)
	}
	if w := call("POST", "/api/teams", `{"name":"Creative team"}`); w.Code != 403 {
		t.Fatal("team write accepted without CSRF")
	}
	csrf = session.CSRFToken
	w = call("POST", "/api/teams", `{"name":"Creative team","platform_role":"platform_admin"}`)
	if w.Code != 422 {
		t.Fatal("team creation accepted privileged fields", w.Code)
	}
	w = call("POST", "/api/teams", `{"name":"Creative team"}`)
	if w.Code != 201 {
		t.Fatalf("team creation: %d %s", w.Code, w.Body.String())
	}
	var team struct {
		ID       uuid.UUID `json:"id"`
		Revision string    `json:"revision"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &team); err != nil || team.ID == uuid.Nil || team.Revision != "1" {
		t.Fatal("invalid team contract", err)
	}
	if strings.Contains(w.Body.String(), "physical_scope_id") || strings.Contains(w.Body.String(), "org_id") {
		t.Fatal("physical storage escaped team DTO")
	}
	w = call("GET", "/api/me/spaces", "")
	if w.Code != 200 || strings.Contains(w.Body.String(), "physical_scope_id") {
		t.Fatal("invalid space projection", w.Code)
	}
	w = call("GET", "/api/teams/"+team.ID.String()+"/members?limit=1", "")
	if w.Code != 200 {
		t.Fatal("filtered member directory unavailable", w.Code)
	}
	// Filtering can hide every row without changing the number of active members.
	w = call("GET", "/api/teams/"+team.ID.String()+"/members?role=viewer", "")
	var filtered struct {
		MemberCount int64             `json:"member_count"`
		Items       []json.RawMessage `json:"items"`
	}
	require.Equal(t, 200, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &filtered))
	require.Empty(t, filtered.Items)
	require.EqualValues(t, 1, filtered.MemberCount)
	for _, query := range []string{"?limit=%ZZ", "?limit=101", "?role=unknown", "?role=member&role=team_admin", "?from=invalid", "?scope_id=other"} {
		if w := call("GET", "/api/teams/"+team.ID.String()+"/members"+query, ""); w.Code != 422 {
			t.Fatal("invalid member query accepted", query, w.Code)
		}
	}
	w = call("PATCH", "/api/teams/"+team.ID.String(), `{"expected_revision":"1","name":"Renamed team"}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "Renamed team") {
		t.Fatal("rename failed", w.Code)
	}
	w = call("PATCH", "/api/teams/"+team.ID.String(), `{"expected_revision":"1","name":"Stale name"}`)
	if w.Code != 409 {
		t.Fatal("stale team edit accepted", w.Code)
	}
	w = call("POST", "/api/teams/"+team.ID.String()+"/leave", `{"expected_revision":"1"}`)
	if w.Code != 409 || !strings.Contains(w.Body.String(), "last_team_administrator") {
		t.Fatal("last administrator left team", w.Code)
	}
	if err := tx.Exec(`UPDATE identity.user_session SET revoked_at=? WHERE id=?`, now, session.SessionID).Error; err != nil {
		t.Fatal(err)
	}
	if w := call("GET", "/api/teams/"+team.ID.String(), ""); w.Code != 401 {
		t.Fatal("revoked session retained team access", w.Code)
	}
}

func TestTeamCreditsHTTPHonorsSessionPrivacyAndCSRF(t *testing.T) {
	tx, _, owner, now := governanceFixture(t)
	require.NoError(t, tx.Exec("UPDATE identity.platform_settings SET team_creation_enabled=true WHERE singleton").Error)
	const email = "credit-recipient@example.invalid"
	auth, member := verifiedTestActor(t, tx, email, now)
	store := pgworkspace.NewTeamStore(tx, func(tx *gorm.DB) workspace.TeamActorAccess {
		return pgidentity.NewTeamActorStore(tx, completionProtector(t))
	}).WithCredits(func(tx *gorm.DB) workspace.TeamCreditBook { return pggateway.NewTeamCreditBook(tx) })
	teams := workspace.NewTeams(store, func() time.Time { return now })
	team, err := teams.Create(t.Context(), owner, uuid.New(), "Team credits")
	require.NoError(t, err)
	require.NoError(t, tx.Exec("INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,'member','active',?,'created')", team.ID, member.ID, now).Error)
	require.NoError(t, pggateway.New(tx, owner, aigateway.Authority).Grant(t.Context(), team.ScopeID, "team-http", 1000))
	gin.SetMode(gin.TestMode)
	router := gin.New()
	h := identityhttp.NewEmailAuthHandler(auth, "http://localhost:3200", false)
	workspacehttp.NewTeamHandler(teams, nil).Register(router.Group("/api", h.RequireSession()))
	operator, err := auth.Login(t.Context(), "governance-admin@example.invalid", "long password for tests", false)
	require.NoError(t, err)
	user, err := auth.Login(t.Context(), email, "long password for tests", false)
	require.NoError(t, err)
	key := uuid.NewString()
	call := func(a identity.AuthResult, method, path, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequestWithContext(t.Context(), method, "/api/teams/"+team.ID.String()+path, strings.NewReader(body))
		req.AddCookie(&http.Cookie{Name: "glowloom_session", Value: a.Token})
		req.Header.Set("Origin", "http://localhost:3200")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-CSRF-Token", a.CSRFToken)
		req.Header.Set("Idempotency-Key", key)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		require.Equal(t, want, w.Code, w.Body.String())
		return w
	}
	path := "/members/" + member.ID.String() + "/credits"
	const body = `{"action":"set","member_revision":"1","expected_revision":"0","amount":"300","reason":"新成员初始额度"}`
	noProof := operator
	noProof.CSRFToken = ""
	call(noProof, "PATCH", path, body, 403)
	call(user, "PATCH", path, body, 403)
	call(operator, "PATCH", path, strings.Replace(body, "300", "3.5", 1), 422)
	call(operator, "PATCH", path, strings.Replace(body, "300", "-1", 1), 422)
	call(operator, "PATCH", path, body, 204)
	call(operator, "PATCH", path, body, 204)
	call(operator, "PATCH", path, strings.Replace(body, "300", "400", 1), 409)
	manager := call(operator, "GET", "/credits", "", 200)
	require.Contains(t, manager.Body.String(), `"available":"1000"`)
	require.Contains(t, manager.Body.String(), `"kind":"grant"`)
	self := call(user, "GET", "/credits", "", 200)
	require.Equal(t, "no-store", self.Header().Get("Cache-Control"))
	require.NotContains(t, self.Body.String(), owner.ID.String())
	require.NotContains(t, self.Body.String(), "1000")
	var page workspacehttp.TeamCreditView
	require.NoError(t, json.Unmarshal(self.Body.Bytes(), &page))
	require.False(t, page.Manager)
	require.Equal(t, "300", page.Available)
	require.Len(t, page.Members, 1)
	require.Equal(t, member.ID, page.Members[0].UserID)
	require.Empty(t, page.Entries)
	for _, suffix := range []string{"?limit=0", "?limit=101", "?limit=20&limit=10", "?user_id=all", "?scope_id=" + team.ScopeID.String(), "?from=2026-12-01T00:00:00Z&to=2026-11-01T00:00:00Z"} {
		call(operator, "GET", "/credits"+suffix, "", 422)
	}
	call(user, "GET", "/credits?user_id="+owner.ID.String(), "", 403)
	call(user, "GET", "/credits?project_id="+uuid.NewString(), "", 403)
	require.NoError(t, teams.ChangeMember(t.Context(), owner, team.ID, member.ID, 1, "suspend", "暂停成员访问测试"))
	call(user, "GET", "/credits", "", 404)
	var count int
	require.NoError(t, tx.Raw(`SELECT count(*) FROM identity.security_event WHERE team_id=? AND action='member.suspend' AND safe_diff->>'previous_status'='active' AND safe_diff->>'status'='suspended'`, team.ID).Row().Scan(&count))
	require.Equal(t, 1, count)
}
