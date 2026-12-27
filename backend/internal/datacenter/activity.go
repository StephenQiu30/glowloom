package datacenter

import (
	"context"
	"math"
	"strings"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"go.uber.org/zap"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

type activity struct {
	ID          uuid.UUID  `gorm:"column:id;primaryKey"`
	Environment string     `gorm:"column:environment"`
	ActorID     *uuid.UUID `gorm:"column:actor_id"`
	At          time.Time  `gorm:"column:at"`
	Kind        string     `gorm:"column:kind"`
	Screen      string     `gorm:"column:screen"`
	Device      string     `gorm:"column:device"`
	Endpoint    string     `gorm:"column:endpoint"`
	RequestID   *uuid.UUID `gorm:"column:request_id"`
	Status      int        `gorm:"column:status"`
	Elapsed     float64    `gorm:"column:elapsed_ms"`
}

func (activity) TableName() string { return "data_center.activity" }

// Collector is process-local. Request completion never waits for analytics I/O.
type Collector struct {
	events  chan activity
	dropped atomic.Uint64
	env     string
}

// NewCollector creates the bounded event buffer for an API process.
func NewCollector(env string) *Collector {
	return &Collector{events: make(chan activity, 4096), env: env}
}
func (w *Collector) enqueue(a activity) bool {
	a.Environment = w.env
	select {
	case w.events <- a:
		return true
	default:
		w.dropped.Add(1)
		return false
	}
}
func validScreen(s string) bool {
	switch s {
	case "home", "explore", "canvas-home", "canvas", "assets", "ai-tools", "motion-studio", "marketing-studio", "short-drama", "conversations", "teams", "account", "billing", "analytics", "notifications", "works", "project", "admin", "other":
		return true
	}
	return false
}

// Capture runs outside protocol recovery. A screen is a client hint, never an authorization input.
func (w *Collector) Capture() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()
		path := c.FullPath()
		if !strings.HasPrefix(path, "/api/") || strings.HasPrefix(path, "/api/platform/data-center") || strings.HasPrefix(path, "/api/platform/log-center") || strings.HasPrefix(path, "/api/platform/diagnostics") || path == "/api/analytics/activity" || c.Request.Method == "OPTIONS" {
			return
		}
		e := activity{ID: uuid.New(), At: time.Now().UTC(), Kind: "http", Endpoint: c.Request.Method + " " + path, Status: c.Writer.Status(), Elapsed: float64(time.Since(start).Microseconds()) / 1000}
		if id := identityhttp.Principal(c).ID; id != uuid.Nil {
			e.ActorID = &id
		}
		if screen := c.GetHeader("X-Glowloom-Screen"); validScreen(screen) {
			e.Screen = screen
		}
		if id, err := uuid.Parse(c.GetString("request_id")); err == nil {
			e.RequestID = &id
		}
		w.enqueue(e)
	}
}

// Run drains activity in batches and expires old events for this environment.
func (w *Collector) Run(ctx context.Context, db *gorm.DB, logger *zap.Logger) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	batch := make([]activity, 0, 256)
	var nextWarning, nextPrune time.Time
	flush := func() {
		if len(batch) == 0 {
			return
		}
		bounded, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		defer cancel()
		if err := db.WithContext(bounded).Clauses(clause.OnConflict{DoNothing: true}).Create(&batch).Error; err != nil {
			w.dropped.Add(uint64(len(batch)))
			if time.Now().After(nextWarning) {
				logger.Warn("data center activity write failed", zap.Uint64("dropped", w.dropped.Load()))
				nextWarning = time.Now().Add(time.Minute)
			}
		}
		batch = batch[:0]
	}
	for {
		select {
		case <-ctx.Done():
			for len(batch) < cap(batch) && len(w.events) > 0 {
				batch = append(batch, <-w.events)
			}
			flush()
			w.dropped.Add(uint64(len(w.events)))
			return
		case a := <-w.events:
			batch = append(batch, a)
			if len(batch) == cap(batch) {
				flush()
			}
		case now := <-tick.C:
			flush()
			if now.After(nextPrune) {
				bounded, cancel := context.WithTimeout(ctx, 2*time.Second)
				expired := db.WithContext(bounded).Model(&activity{}).Select("id").Where("environment=? AND at<?", w.env, now.Add(-32*24*time.Hour)).Order("at").Limit(5000)
				res := db.WithContext(bounded).Where("id IN (?)", expired).Delete(&activity{})
				cancel()
				nextPrune = now.Add(time.Minute)
				if res.Error != nil {
					logger.Warn("data center activity retention failed")
				} else if res.RowsAffected == 5000 {
					nextPrune = now
				}
			}
		}
	}
}

// PageSignal contains no URL, error text, user ID or arbitrary metadata.
type PageSignal struct {
	ID     string  `json:"id" binding:"required"`
	Screen string  `json:"screen" binding:"required"`
	Device string  `json:"device" binding:"required"`
	Kind   string  `json:"kind" binding:"required"`
	Value  float64 `json:"value"`
}

// Signal validates a single authenticated browser sample.
//
// @Summary Record authenticated browser activity
// @ID recordPageSignal
// @Tags dataCenter
// @Accept json
// @Param body body PageSignal true "Screen or performance sample"
// @Success 202
// @Router /api/analytics/activity [post]
func (w *Collector) Signal(c *gin.Context) {
	var in PageSignal
	if !httpapi.DecodeLimit(c, &in, 512) {
		return
	}
	a := identityhttp.Principal(c)
	id, err := uuid.Parse(in.ID)
	valid := false
	switch in.Kind {
	case "view", "js_error":
		valid = in.Value == 0
	case "cls":
		valid = in.Value <= 100
	case "lcp", "inp":
		valid = in.Value <= 3_600_000
	}
	if a.ID == uuid.Nil || err != nil || id == uuid.Nil || !validScreen(in.Screen) || (in.Device != "mobile" && in.Device != "desktop") || !valid || in.Value < 0 || math.IsNaN(in.Value) {
		httpapi.WriteProblem(c, 422, "invalid_request", nil)
		return
	}
	key := uuid.NewSHA1(a.ID, []byte(w.env+"/"+id.String()+"/"+in.Kind))
	if !w.enqueue(activity{ID: key, ActorID: &a.ID, At: time.Now().UTC(), Kind: in.Kind, Screen: in.Screen, Device: in.Device, Elapsed: in.Value}) {
		httpapi.WriteProblem(c, 503, "dependency_unavailable", nil)
		return
	}
	c.Status(202)
}
