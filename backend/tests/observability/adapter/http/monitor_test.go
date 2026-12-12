package http_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	monitorhttp "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/http"
)

func TestPrivateMetricsRedactRequestIDs(t *testing.T) {
	m := monitorhttp.NewMonitor()
	r := gin.New()
	r.Use(m.Middleware())
	r.GET("/jobs/:id", func(c *gin.Context) { c.Status(503) })
	r.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(t.Context(), "GET", "/jobs/private-job-id?secret=private-query", nil))
	m.Source("web", time.Unix(200, 0), true, 1)
	token := strings.Repeat("a", 32)
	h := m.Handler(token)
	for _, auth := range []string{"", "Bearer wrong", "Bearer " + token} {
		req := httptest.NewRequestWithContext(t.Context(), "GET", "/internal/metrics", nil)
		req.Header.Set("Authorization", auth)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if auth != "Bearer "+token {
			if w.Code != http.StatusUnauthorized {
				t.Fatal("scrape accepted")
			}
			continue
		}
		body := w.Body.String()
		if w.Code != 200 || strings.Contains(body, "private-") || !strings.Contains(body, `route="/jobs/:id",status_class="5xx"`) || !strings.Contains(body, `glowloom_log_probe_timestamp_seconds{source="web"} 200`) {
			t.Fatal("invalid metrics projection")
		}
	}
}
