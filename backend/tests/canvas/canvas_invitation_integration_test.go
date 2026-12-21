package canvas_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/credentialproof"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

func TestIndependentCanvasInvitationReturnsAuthorizedOriginalCanvas(t *testing.T) {
	canvasDB := independentCanvasDatabase(t)
	origin, serviceToken := startCanvasLifecycle(t, canvasDB)
	lifecycle, err := canvaswire.NewLifecycleClient(origin, serviceToken)
	require.NoError(t, err)
	t.Cleanup(func() { _ = lifecycle.Close() })
	var fixtureConfig config.Config
	first, member, team, _ := newTeamLiveFixtures(t, func(cfg *config.Config) {
		cfg.CanvasLifecycleOrigin, cfg.CanvasServiceToken = origin, serviceToken
		fixtureConfig = *cfg
	})
	registration := canvas.ProjectRegistration{OperationID: uuid.New(), ProjectID: first.doc.ProjectID, CanvasID: first.doc.ID,
		OrgID: first.actor.OrgID, ScopeID: first.actor.ScopeID, Name: "邀请验收画布"}
	state, err := lifecycle.RegisterProject(t.Context(), registration)
	require.NoError(t, err)
	require.Equal(t, canvas.ProjectRegistered, state)
	recipient := identityfixture.Create(t, first.db, fixtureConfig, "Canvas invite recipient", uuid.NewString()+"Aa!")
	request := func(t *testing.T, auth identity.AuthResult, path, key string, body any, want int) map[string]any {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, first.server.URL+"/api"+path, bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", liveOrigin)
		req.Header.Set("X-CSRF-Token", auth.CSRFToken)
		if key == "" {
			key = uuid.NewString()
		}
		req.Header.Set("Idempotency-Key", key)
		req.AddCookie(&http.Cookie{Name: "glowloom_session", Value: auth.Token})
		resp, err := first.server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		payload, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != want {
			t.Fatalf("%s: status %d, want %d (%s)", path, resp.StatusCode, want, payload)
		}
		var result map[string]any
		if len(payload) > 0 && json.Unmarshal(payload, &result) != nil {
			t.Fatalf("%s returned invalid JSON", path)
		}
		return result
	}
	path := "/canvases/" + first.doc.ID.String() + "/invitations"
	email := map[string]string{"email": recipient.User.Email}
	request(t, member.auth, path, uuid.NewString(), email, http.StatusForbidden)
	key := uuid.NewString()
	issued := request(t, first.auth, path, key, email, http.StatusCreated)
	replayed := request(t, first.auth, path, key, email, http.StatusCreated)
	if issued["url"] == nil || issued["url"] != replayed["url"] {
		t.Fatal("signing retry must return original link")
	}
	expires, err := time.Parse(time.RFC3339, issued["expires_at"].(string))
	if err != nil || time.Until(expires) < 47*time.Hour+59*time.Minute || time.Until(expires) > 48*time.Hour {
		t.Fatal("unexpected expiry", err)
	}
	link, err := url.Parse(issued["url"].(string))
	if err != nil || link.Path != "/invitations" || link.RawQuery != "" {
		t.Fatal("unexpected invite URL")
	}
	token := strings.TrimPrefix(link.Fragment, "token=")
	tokenBody := map[string]string{"token": token}
	request(t, member.auth, "/canvas-invitations/accept", "", tokenBody, http.StatusForbidden)
	request(t, recipient, "/invitations/accept", "", tokenBody, http.StatusUnprocessableEntity)
	public := request(t, identity.AuthResult{}, "/invitations/preview", "", tokenBody, http.StatusOK)
	if public["canvas_invitation"] != true || public["team_name"] != nil || public["team_id"] != nil || public["canvas_id"] != nil || public["email"] != nil {
		t.Fatal("public invitation preview exposed private destination metadata")
	}
	request(t, first.auth, path+"/"+issued["id"].(string)+"/link", "", nil, http.StatusOK)
	for range 2 {
		accepted := request(t, recipient, "/canvas-invitations/accept", "", tokenBody, http.StatusOK)
		if accepted["canvas_id"] != first.doc.ID.String() || accepted["project_id"] != first.doc.ProjectID.String() || accepted["scope_id"] != first.actor.ScopeID.String() {
			t.Fatal("acceptance lost original destination")
		}
	}
	var n int
	if err := first.db.Raw("SELECT count(*) FROM workspace.team_member WHERE team_id=? AND user_id=? AND role='member' AND status='active'", team, recipient.User.ID).Scan(&n).Error; err != nil || n != 1 {
		t.Fatal(n, err)
	}
	request(t, first.auth, path+"/"+issued["id"].(string)+"/link", "", nil, http.StatusUnprocessableEntity)
	var cleared bool
	if err := first.db.Raw("SELECT link_secret IS NULL FROM identity.invitation WHERE id=?", issued["id"]).Scan(&cleared).Error; err != nil || !cleared {
		t.Fatal("accepted invitation retains recoverable proof", err)
	}

	t.Run("registration does not join until explicit acceptance", func(t *testing.T) {
		newEmail := uuid.NewString() + "@fixture.invalid"
		issued := request(t, first.auth, path, uuid.NewString(), map[string]string{"email": newEmail}, http.StatusCreated)
		link, err := url.Parse(issued["url"].(string))
		if err != nil {
			t.Fatal(err)
		}
		token := strings.TrimPrefix(link.Fragment, "token=")
		const testTerms = "canvas-invitation-test-terms"
		protector, err := credentialproof.LoadValue(fixtureConfig.IdentityKey)
		if err != nil {
			t.Fatal(err)
		}
		store := pgidentity.NewInvitationEmailStore(first.db, func(tx *gorm.DB) identity.TeamGovernance {
			return pgworkspace.NewTeamGovernance(tx, pggateway.NewTeamCreditBook(tx))
		})
		auth := identity.NewEmailAuth(store, protector, identity.EmailPolicy{
			TermsVersion: testTerms, SourceHourlyLimit: 100, GlobalHourlyLimit: 1000,
		}, time.Now)
		start, err := auth.StartRegistrationFrom(t.Context(), newEmail, token, "canvas-invitation-test")
		if err != nil {
			t.Fatal(err)
		}
		var mail struct {
			EventID          uuid.UUID
			KeyID            string
			EncryptedPayload []byte
		}
		if err := first.db.Raw(`SELECT event_id,key_id,encrypted_payload FROM identity.mail_delivery WHERE recipient=? AND template='registration_code' ORDER BY created_at DESC LIMIT 1`, newEmail).Scan(&mail).Error; err != nil {
			t.Fatal(err)
		}
		payload, err := protector.Open(mail.EventID, mail.KeyID, mail.EncryptedPayload)
		if err != nil {
			t.Fatal(err)
		}
		var contents map[string]string
		if err = json.Unmarshal(payload, &contents); err != nil {
			t.Fatal(err)
		}
		proof, err := auth.VerifyRegistration(t.Context(), start.OperationID, start.FlowSecret, contents["code"])
		if err != nil {
			t.Fatal(err)
		}
		password := uuid.NewString() + "Aa!"
		userID, err := auth.CompleteRegistration(t.Context(), identity.CompleteRegistrationInput{
			OperationID: start.OperationID, FlowSecret: start.FlowSecret, Grant: proof.Grant, DisplayName: "新同事",
			Password: password, ConfirmPassword: password, TermsAccepted: true, TermsVersion: testTerms,
		})
		if err != nil {
			t.Fatal(err)
		}
		if err = first.db.Raw("SELECT count(*) FROM workspace.team_member WHERE team_id=? AND user_id=?", team, userID).Scan(&n).Error; err != nil || n != 0 {
			t.Fatal("registering alone added membership", n, err)
		}
		signedIn, err := auth.Login(t.Context(), newEmail, password, false)
		if err != nil {
			t.Fatal(err)
		}
		out := request(t, signedIn, "/canvas-invitations/accept", "", map[string]string{"token": token}, http.StatusOK)
		if out["available"] != true || out["canvas_id"] != first.doc.ID.String() {
			t.Fatal("new account did not reach invited canvas")
		}
	})

	t.Run("expiry removes recoverable link", func(t *testing.T) {
		email := uuid.NewString() + "@fixture.invalid"
		issued := request(t, first.auth, path, uuid.NewString(), map[string]string{"email": email}, http.StatusCreated)
		id := issued["id"].(string)
		if err := first.db.Exec("UPDATE identity.invitation SET expires_at=statement_timestamp()-interval '1 second' WHERE id=?", id).Error; err != nil {
			t.Fatal(err)
		}
		request(t, first.auth, path+"/"+id+"/link", "", nil, http.StatusUnprocessableEntity)
		if err := pgidentity.NewStore(first.db).ExpireCanvasInvitationLinks(t.Context(), time.Now().UTC(), 200); err != nil {
			t.Fatal(err)
		}
		if err := first.db.Raw("SELECT status='expired' AND link_secret IS NULL FROM identity.invitation WHERE id=?", id).Scan(&cleared).Error; err != nil || !cleared {
			t.Fatal("expiry did not clear the protected link", err)
		}
	})

	t.Run("team management revokes canvas invitation", func(t *testing.T) {
		guest := identityfixture.Create(t, first.db, fixtureConfig, "Revoked canvas guest", uuid.NewString()+"Aa!")
		issued := request(t, first.auth, path, uuid.NewString(), map[string]string{"email": guest.User.Email}, http.StatusCreated)
		link, err := url.Parse(issued["url"].(string))
		if err != nil {
			t.Fatal(err)
		}
		id := issued["id"].(string)
		request(t, first.auth, "/me/reauthentication", "", map[string]string{"password": teamLiveAdminPassword}, http.StatusNoContent)
		request(t, first.auth, "/teams/"+team.String()+"/invitations/"+id+"/revoke", "", map[string]string{
			"expected_revision": "1", "reason": "Withdraw canvas invitation before acceptance",
		}, http.StatusNoContent)
		request(t, guest, "/canvas-invitations/accept", "", map[string]string{"token": strings.TrimPrefix(link.Fragment, "token=")}, http.StatusUnprocessableEntity)
		if err := first.db.Raw("SELECT status='revoked' AND link_secret IS NULL FROM identity.invitation WHERE id=?", id).Scan(&cleared).Error; err != nil || !cleared {
			t.Fatal("revocation did not clear the protected link", err)
		}
	})

	t.Run("target disappearance rolls back membership", func(t *testing.T) {
		guest := identityfixture.Create(t, first.db, fixtureConfig, "Unavailable canvas guest", uuid.NewString()+"Aa!")
		issued := request(t, first.auth, path, uuid.NewString(), map[string]string{"email": guest.User.Email}, http.StatusCreated)
		link, err := url.Parse(issued["url"].(string))
		if err != nil {
			t.Fatal(err)
		}
		state, err := lifecycle.AbortProject(t.Context(), registration)
		require.NoError(t, err)
		require.Equal(t, canvas.ProjectAborted, state)
		request(t, guest, "/canvas-invitations/accept", "", map[string]string{"token": strings.TrimPrefix(link.Fragment, "token=")}, http.StatusNotFound)
		if err := first.db.Raw("SELECT count(*) FROM workspace.team_member WHERE team_id=? AND user_id=?", team, guest.User.ID).Scan(&n).Error; err != nil || n != 0 {
			t.Fatal("the unavailable canvas left behind membership", n, err)
		}
	})
}
