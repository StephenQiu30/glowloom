package http

import (
	"crypto/subtle"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Monitor owns a private registry for one process. Labels never contain user input or IDs.
type Monitor struct {
	registry *prometheus.Registry
	duration *prometheus.HistogramVec
	probe    *prometheus.GaugeVec
	backlog  *prometheus.GaugeVec
	rejected *prometheus.CounterVec
}

// NewMonitor registers the Go runtime, process and bounded diagnostic signals.
func NewMonitor() *Monitor {
	m := &Monitor{registry: prometheus.NewRegistry(),
		duration: prometheus.NewHistogramVec(prometheus.HistogramOpts{Name: "glowloom_http_request_duration_seconds", Help: "Completed API requests grouped by route template and status class."}, []string{"route", "status_class"}),
		probe:    prometheus.NewGaugeVec(prometheus.GaugeOpts{Name: "glowloom_log_probe_timestamp_seconds", Help: "Last end-to-end probe observed in the investigation index."}, []string{"source"}),
		backlog:  prometheus.NewGaugeVec(prometheus.GaugeOpts{Name: "glowloom_log_projection_backlog", Help: "Whether the diagnostics reader has a full pending batch or a read error."}, []string{"source"}),
		rejected: prometheus.NewCounterVec(prometheus.CounterOpts{Name: "glowloom_log_rejected_total", Help: "Invalid diagnostic projections rejected by the reader."}, []string{"source"})}
	m.registry.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}), m.duration, m.probe, m.backlog, m.rejected)
	return m
}

// Middleware records latency by route template after each request.
func (m *Monitor) Middleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()
		route := c.FullPath()
		if route == "/internal/metrics" {
			return
		}
		if route == "" {
			route = "unmatched"
		}
		m.duration.WithLabelValues(route, strconv.Itoa(c.Writer.Status()/100)+"xx").Observe(time.Since(start).Seconds())
	}
}

// Source reports progress only after the database transaction commits.
func (m *Monitor) Source(service string, probe time.Time, backlog bool, rejected int) {
	m.probe.WithLabelValues(service)
	if !probe.IsZero() {
		m.probe.WithLabelValues(service).Set(float64(probe.Unix()))
	}
	m.backlog.WithLabelValues(service).Set(0)
	if backlog {
		m.backlog.WithLabelValues(service).Set(1)
	}
	m.rejected.WithLabelValues(service).Add(float64(rejected))
}

// Handler authenticates private scrapes before collecting runtime metrics.
func (m *Monitor) Handler(token string) http.Handler {
	scrape := promhttp.HandlerFor(m.registry, promhttp.HandlerOpts{})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if len(token) < 32 || !ok || subtle.ConstantTimeCompare([]byte(auth), []byte(token)) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		scrape.ServeHTTP(w, r)
	})
}
