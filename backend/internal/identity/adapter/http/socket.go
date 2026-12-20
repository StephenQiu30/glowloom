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
	if !h.socketProof(r, csrf, result.CSRFToken) {
		return application.Principal{}, time.Time{}, application.ErrForbidden
	}
	return sessionPrincipal(result), result.AccessExpiresAt, nil
}

func (h *EmailAuthHandler) socketProof(r *http.Request, csrf, cookie string) bool {
	return h.origin != "" && r.Header.Get("Origin") == h.origin && csrf != "" && subtle.ConstantTimeCompare([]byte(csrf), []byte(cookie)) == 1
}

// SocketAccessCheck authenticates under the caller's row locks and returns
// the first expiry that can invalidate this particular admission.
type SocketAccessCheck func(application.SocketSessionReader) (application.Principal, time.Time, error)

// PrepareSocketAccess accepts only forwarded Access credentials. Verify the
// cookie against both the join message and the durable session's CSRF hash.
func (h *EmailAuthHandler) PrepareSocketAccess(ctx context.Context, r *http.Request, csrf string) (SocketAccessCheck, error) {
	token, cookie, err := SocketAccessCredentials(r, h.secure)
	if err != nil {
		return nil, err
	}
	if !h.socketProof(r, csrf, cookie) {
		return nil, application.ErrForbidden
	}
	verify, err := h.auth.PrepareSocketAccess(ctx, token, cookie)
	if err != nil {
		return nil, err
	}
	return func(reader application.SocketSessionReader) (application.Principal, time.Time, error) {
		result, err := verify(reader)
		if err != nil {
			return application.Principal{}, time.Time{}, err
		}
		// The scope or project lock can wait past a valid session's idle
		// deadline. Carry the same bound through the final Canvas fence.
		deadline := result.AccessExpiresAt
		if idle := result.Session.IdleExpiresAt(); idle.Before(deadline) {
			deadline = idle
		}
		if end := result.Session.AbsoluteExpiresAt; end.Before(deadline) {
			deadline = end
		}
		return sessionPrincipal(result), deadline, nil
	}, nil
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
