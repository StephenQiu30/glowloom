package canvasfixture

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/identityruntime"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/refreshredis"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/sessiontoken"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

// Access creates a real, isolated identity session for Canvas HTTP and WebSocket fixtures.
func Access(t *testing.T, db *gorm.DB, origin string) (*identity.Auth, identity.AuthResult, identity.Principal) {
	t.Helper()
	redisURL := os.Getenv("GLOWLOOM_TEST_CANVAS_REDIS_URL")
	if redisURL == "" {
		t.Skip("set GLOWLOOM_TEST_CANVAS_REDIS_URL to isolated Redis to test Access and WebSocket")
	}
	cfg := identityfixture.Configure(t, config.Config{Env: "local", PublicOrigin: origin})
	password := uuid.NewString() + "Aa!"
	account := identityfixture.Create(t, db, cfg, "Canvas MCP editor", password)
	auth, err := identityruntime.NewAuth(db, cfg, time.Now)
	require.NoError(t, err)
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	private := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	public := pem.EncodeToMemory(&pem.Block{Type: "RSA PUBLIC KEY", Bytes: x509.MarshalPKCS1PublicKey(&key.PublicKey)})
	signer, err := sessiontoken.New("fixture", private, map[string][]byte{"fixture": public})
	require.NoError(t, err)
	receipts, err := sessiontoken.NewReceiptProtector(make([]byte, 32))
	require.NoError(t, err)
	redisConfig, err := redis.ParseURL(redisURL)
	require.NoError(t, err)
	redisClient := redis.NewClient(redisConfig)
	t.Cleanup(func() { _ = redisClient.Close() })
	coordinator, err := refreshredis.New(redisClient)
	require.NoError(t, err)
	auth.WithSessionSecurity(signer, receipts, coordinator)
	login, err := auth.Login(t.Context(), account.User.Email, password, false)
	require.NoError(t, err)
	require.NotEmpty(t, login.AccessToken)
	actor := identity.Principal{ID: login.User.ID, OrgID: login.User.OrgID, ScopeID: identityfixture.Scope(t, db, login.User.ID), SessionID: login.Session.ID, CredentialEpoch: login.User.SessionEpoch, PlatformEpoch: login.User.PlatformEpoch, PlatformRole: login.User.PlatformRole}
	return auth, login, actor
}
