package http

import (
	"context"
	"crypto/subtle"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// AuthenticateSocket rechecks original cookies and CSRF without recording user
// activity or writing HTTP headers after the connection has been upgraded.
func (h *EmailAuthHandler) AuthenticateSocket(ctx context.Context, r *http.Request, csrf string) (application.Principal, error) {
	actor, _, err := h.AuthenticateSocketAccess(ctx, r, csrf)
	return actor, err
}

// AuthenticateSocketAccess returns the verified Access expiry for a service
// that must keep its durable authorization fenced by that same credential.
func (h *EmailAuthHandler) AuthenticateSocketAccess(ctx context.Context, r *http.Request, csrf string) (application.Principal, time.Time, error) {
	c := &gin.Context{Request: r.Clone(ctx)}
	result, err := h.authenticateRequest(c, application.NoActivity)
	if err != nil {
		return application.Principal{}, time.Time{}, err
	}
	if h.origin == "" || r.Header.Get("Origin") != h.origin || csrf == "" || subtle.ConstantTimeCompare([]byte(csrf), []byte(result.CSRFToken)) != 1 {
		return application.Principal{}, time.Time{}, application.ErrForbidden
	}
	h.setPrincipal(c, result)
	return Principal(c), result.AccessExpiresAt, nil
}

// SocketAccessCredentials selects current Access and CSRF material for forwarding
// without sending the Refresh cookie or accepting a legacy session.
func SocketAccessCredentials(r *http.Request, secure bool) (access, csrf string, err error) {
	cookies, err := readSessionCookies(r, secure)
	if err != nil {
		return "", "", application.ErrSessionInvalid
	}
	access = cookies[sessionCookieName(secure, "access")]
	csrf = cookies[sessionCookieName(secure, "csrf")]
	if access == "" && cookies[sessionCookieName(secure, "refresh")] != "" {
		return "", "", application.ErrAccessExpired
	}
	if access == "" || csrf == "" {
		return "", "", application.ErrSessionInvalid
	}
	return access, csrf, nil
}

// SetSocketAccessCredentials reconstructs only the cookies used by AuthenticateSocket.
func SetSocketAccessCredentials(r *http.Request, secure bool, access, csrf string) {
	r.AddCookie(&http.Cookie{Name: sessionCookieName(secure, "access"), Value: access})
	r.AddCookie(&http.Cookie{Name: sessionCookieName(secure, "csrf"), Value: csrf})
}
