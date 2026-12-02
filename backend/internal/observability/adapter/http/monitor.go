package http

import (
	"context"
	"crypto/subtle"
	"math"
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
	registry    *prometheus.Registry
	unconfirmed prometheus.Counter
	pending     prometheus.Gauge
	oldest      prometheus.Gauge
	duration    *prometheus.HistogramVec
	probe       *prometheus.GaugeVec
	backlog     *prometheus.GaugeVec
	rejected    *prometheus.CounterVec
}

// NewMonitor registers the Go runtime, process and bounded diagnostic signals.
func NewMonitor() *Monitor {
	m := &Monitor{registry: prometheus.NewRegistry(),
		unconfirmed: prometheus.NewCounter(prometheus.CounterOpts{Name: "glowloom_log_unconfirmed_total", Help: "Backend request events dropped or not acknowledged by Kafka."}),
		pending:     prometheus.NewGauge(prometheus.GaugeOpts{Name: "glowloom_outbox_pending", Help: "Unpublished business events awaiting delivery."}),
		oldest:      prometheus.NewGauge(prometheus.GaugeOpts{Name: "glowloom_outbox_oldest_seconds", Help: "Age of the oldest pending business event."}),
		duration:    prometheus.NewHistogramVec(prometheus.HistogramOpts{Name: "glowloom_http_request_duration_seconds", Help: "Completed API requests grouped by route template and status class."}, []string{"route", "status_class"}),
		probe:       prometheus.NewGaugeVec(prometheus.GaugeOpts{Name: "glowloom_log_probe_timestamp_seconds", Help: "Timestamp of the last source event observed in the investigation index."}, []string{"source"}),
		backlog:     prometheus.NewGaugeVec(prometheus.GaugeOpts{Name: "glowloom_log_projection_backlog", Help: "Whether indexing failed or the last indexed request was delayed by over one minute."}, []string{"source"}),
		rejected:    prometheus.NewCounterVec(prometheus.CounterOpts{Name: "glowloom_log_rejected_total", Help: "Invalid diagnostic projections rejected by the reader."}, []string{"source"})}
	m.registry.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}), m.unconfirmed, m.pending, m.oldest, m.duration, m.probe, m.backlog, m.rejected)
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

// ObserveOutbox samples the delivery backlog outside requests and reports unknown on database failure.
func (m *Monitor) ObserveOutbox(ctx context.Context, read func(context.Context) (int64, float64, error)) {
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	for ctx.Err() == nil {
		limited, cancel := context.WithTimeout(ctx, 2*time.Second)
		count, oldest, err := read(limited)
		cancel()
		if err != nil {
			m.pending.Set(math.NaN())
			m.oldest.Set(math.NaN())
		} else {
			m.pending.Set(float64(count))
			m.oldest.Set(oldest)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// DeliveryUnconfirmed counts a failed best-effort backend publication, even during an outage.
func (m *Monitor) DeliveryUnconfirmed() { m.unconfirmed.Inc() }
