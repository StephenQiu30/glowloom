package websocket

import (
	"context"
	"crypto/subtle"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

// HocuspocusRuntime locates the co-deployed private Node listener.
type HocuspocusRuntime interface {
	CollaborationEndpoint() (string, string)
}

// WithHocuspocus configures the private collaboration endpoint for live rooms.
func (h *Handler) WithHocuspocus(runtime HocuspocusRuntime) *Handler {
	h.endpoint, h.runtimeToken = runtime.CollaborationEndpoint()
	return h
}

// Route the upgrade once. Only Node handles the public socket protocol.
func (h *Handler) collaborate(lifetime context.Context, c *gin.Context, id uuid.UUID) {
	local, ok := c.Request.Context().Value(http.LocalAddrContextKey).(*net.TCPAddr)
	if !ok || h.endpoint == "" || len(h.runtimeToken) < 32 || !strings.EqualFold(c.GetHeader("Upgrade"), "websocket") {
		c.AbortWithStatus(http.StatusServiceUnavailable)
		return
	}
	ctx, cancel := context.WithCancel(c.Request.Context())
	defer cancel()
	stop := context.AfterFunc(lifetime, cancel)
	defer stop()
	proxy := httputil.ReverseProxy{Rewrite: func(pr *httputil.ProxyRequest) {
		pr.Out.URL = &url.URL{Scheme: "http", Host: h.endpoint, Path: "/live/" + id.String()}
		pr.Out.Host = h.endpoint
		pr.Out.Header.Set("X-Canvas-Runtime", h.runtimeToken)
		pr.Out.Header.Set("X-Canvas-Command-Port", strconv.Itoa(local.Port))
	}}
	proxy.ServeHTTP(c.Writer, c.Request.WithContext(ctx))
}

// The private command stream accepts only the local collaboration service.
// The end user's credentials and project rights are still checked on join and commit.
func (h *Handler) commands(ctx context.Context, c *gin.Context) {
	host, _, err := net.SplitHostPort(c.Request.RemoteAddr)
	if err != nil || !net.ParseIP(host).IsLoopback() || len(h.runtimeToken) < 32 || subtle.ConstantTimeCompare([]byte(c.GetHeader("X-Canvas-Runtime")), []byte(h.runtimeToken)) != 1 || !originAllowed(c.GetHeader("Origin"), h.origin) {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	id, err := uuid.Parse(c.Param("id"))
	if err != nil || id == uuid.Nil {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	c.Request.Header.Del("X-Canvas-Runtime")
	h.accept(ctx, c, id)
}
