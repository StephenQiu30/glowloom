package identity_test

import (
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type announcementReadStore struct {
	application.NotificationStore
	read func(context.Context) error
}

func (s announcementReadStore) Display(ctx context.Context, _ *application.Principal, _ func() time.Time) (application.NotificationDisplayView, error) {
	return application.NotificationDisplayView{}, s.read(ctx)
}

func TestPublicAnnouncementRead(t *testing.T) {
	for _, tt := range []struct {
		name       string
		disconnect bool
		failure    error
		want       int
	}{
		{"success", false, nil, http.StatusOK},
		{"client disconnects during read", true, nil, 499},
		{"dependency canceled with live client", false, context.Canceled, http.StatusServiceUnavailable},
		{"timeout", false, context.DeadlineExceeded, http.StatusServiceUnavailable},
		{"store unavailable", false, errors.New("database unavailable"), http.StatusServiceUnavailable},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			store := announcementReadStore{read: func(ctx context.Context) error {
				if tt.disconnect {
					cancel()
					return ctx.Err()
				}
				return tt.failure
			}}
			router := gin.New()
			identityhttp.NewNotificationHandler(application.NewNotifications(store, time.Now)).RegisterPublic(router.Group("/api"))
			response := httptest.NewRecorder()
			router.ServeHTTP(response, httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/announcements/public", nil))
			if response.Code != tt.want {
				t.Fatalf("status = %d, want %d", response.Code, tt.want)
			}
			if tt.disconnect && response.Body.Len() != 0 {
				t.Fatal("sent a problem response to a disconnected client")
			}
		})
	}
}

type sessionReadStore struct{ failure error }

func (s sessionReadStore) EmailTransaction(_ context.Context, _ func(application.EmailTx) error) error {
	return s.failure
}

func TestSessionReadDisconnect(t *testing.T) {
	for _, tt := range []struct {
		name       string
		disconnect bool
		err        error
		want       int
	}{
		{"canceled read", true, context.Canceled, 499},
		{"dependency canceled with live client", false, context.Canceled, http.StatusServiceUnavailable},
		{"expired access still requires renewal", true, application.ErrAccessExpired, http.StatusUnauthorized},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			if tt.disconnect {
				cancel()
			}
			auth := application.NewEmailAuth(sessionReadStore{tt.err}, v2Proof{}, application.EmailPolicy{}, time.Now)
			router := gin.New()
			identityhttp.NewEmailAuthHandler(auth, "https://fixture.invalid", false).Register(router.Group("/api"))
			req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/session", nil)
			req.AddCookie(&http.Cookie{Name: "glowloom_session", Value: base64.RawURLEncoding.EncodeToString(make([]byte, 32))})
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			if rec.Code != tt.want {
				t.Fatalf("status = %d, want %d", rec.Code, tt.want)
			}
		})
	}
}
