package app

import (
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// registerCanvasGatewayProxy mounts transparent HTTP and WebSocket reverse-proxy
// routes on the unified Go backend gateway so clients connect to a single backend
// origin without any external nginx reverse proxy.
func registerCanvasGatewayProxy(api *gin.RouterGroup, rawOrigin string) error {
	target, err := url.Parse(strings.TrimSpace(rawOrigin))
	if err != nil || target.Host == "" || (target.Scheme != "http" && target.Scheme != "https") {
		return fmt.Errorf("invalid canvas http origin: %q", rawOrigin)
	}
	target.Path = ""
	target.RawQuery = ""
	target.Fragment = ""

	proxy := &httputil.ReverseProxy{
		FlushInterval: -1,
		Transport: &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			MaxIdleConns:          128,
			MaxIdleConnsPerHost:   64,
			IdleConnTimeout:       90 * time.Second,
			ResponseHeaderTimeout: 60 * time.Second,
			ExpectContinueTimeout: 1 * time.Second,
		},
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			// Preserve the caller's original Host and Origin so Canvas origin/CSRF checks succeed.
			pr.Out.Host = pr.In.Host
			pr.SetXForwarded()
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"code":"canvas_unavailable"}`))
		},
	}

	forward := func(c *gin.Context) {
		proxy.ServeHTTP(c.Writer, c.Request)
	}

	// WebSocket live collaboration endpoint (Go's ReverseProxy natively handles HTTP/1.1 Upgrade).
	api.GET("/canvases/:id/live", forward)

	// Canvas location, document, director-recovery, and assistant HTTP routes.
	api.GET("/canvas-locations/:id", forward)
	api.GET("/projects/:pid/canvases", forward)
	api.POST("/projects/:pid/canvases", forward)
	api.GET("/canvases/:id", forward)
	api.PATCH("/canvases/:id", forward)
	api.DELETE("/canvases/:id", forward)
	api.GET("/canvases/:id/director-recovery/:nid", forward)
	api.PUT("/canvases/:id/director-recovery/:nid", forward)
	api.DELETE("/canvases/:id/director-recovery/:nid", forward)
	api.GET("/canvases/:id/assistant-sessions", forward)
	api.POST("/canvases/:id/assistant-sessions", forward)
	api.GET("/canvases/:id/assistant-sessions/:sid", forward)
	api.POST("/canvases/:id/assistant-sessions/:sid/turns", forward)
	return nil
}
