package analytics_test

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/credentialproof"
	authhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	authpg "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	auth "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	obshttp "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/http"
	obspg "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/postgres"
)

func TestLogCenterDelegatedSessionThroughPlatformMiddleware(t *testing.T) {
	tx := analyticsTransaction(t)
	now := time.Now().UTC()
	clock := func() time.Time { return now }
	p := seedActor(t, tx, now, uuid.New())
	proof, e := credentialproof.New("fixture", bytes.Repeat([]byte{1}, 32), bytes.Repeat([]byte{2}, 32))
	if e != nil {
		t.Fatal(e)
	}
	raw := make([]byte, 32)
	if _, e = rand.Read(raw); e != nil {
		t.Fatal(e)
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	hash := sha256.Sum256(raw)
	csrf := base64.RawURLEncoding.EncodeToString(proof.Digest("session_csrf", p.SessionID, token))
	csrfHash := sha256.Sum256([]byte(csrf))
	run(t, tx, "UPDATE identity.user_session SET token_hash=?,csrf_hash=? WHERE id=?", hash[:], csrfHash[:], p.SessionID)
	run(t, tx, "INSERT INTO log_center.access_grant VALUES(?,'local','support',?)", p.ID, p.ScopeID)
	r := gin.New()
	h := authhttp.NewEmailAuthHandler(auth.NewEmailAuth(authpg.NewInvitationEmailStore(tx, nil), proof, auth.EmailPolicy{TermsVersion: "fixture"}, clock), "http://localhost:1122", false)
	api := r.Group("/api", h.RequireSession())
	obshttp.RegisterCenter(api, obspg.NewCenter(tx, "local", clock), clock)
	api.GET("/platform/admin-only", func(c *gin.Context) { c.Status(200) })
	call := func(method, path string, write bool) int {
		t.Helper()
		req := httptest.NewRequestWithContext(t.Context(), method, path, bytes.NewBufferString(`{"group":"00000000000000000000000000000000","state":"investigating","revision":0}`))
		req.AddCookie(&http.Cookie{Name: "glowloom_session", Value: token})
		if write {
			req.Header.Set("Origin", "http://localhost:1122")
			req.Header.Set("X-CSRF-Token", csrf)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w.Code
	}
	if v := call("GET", "/api/platform/log-center?lookup="+uuid.NewString(), false); v != 200 {
		t.Fatal("support lookup", v)
	}
	for _, path := range []string{"/api/platform/log-center/export", "/api/platform/log-center/analytics", "/api/platform/admin-only"} {
		if v := call("GET", path, false); v != 403 {
			t.Fatal(path, v)
		}
	}
	if v := call("POST", "/api/platform/log-center/investigations", true); v != 403 {
		t.Fatal("support mutation", v)
	}
	run(t, tx, "UPDATE log_center.access_grant SET role='oncall' WHERE account_id=?", p.ID)
	if v := call("POST", "/api/platform/log-center/investigations", false); v != 403 {
		t.Fatal("missing origin/CSRF", v)
	}
	run(t, tx, "DELETE FROM log_center.access_grant WHERE account_id=?", p.ID)
	if v := call("GET", "/api/platform/log-center", false); v != 403 {
		t.Fatal("revoked permission", v)
	}
}
