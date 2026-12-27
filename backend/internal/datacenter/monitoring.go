package datacenter

import (
	"context"
	"net/url"
	"regexp"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"

	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// UsageMetrics keeps unknown measurements nullable. Credits are exact decimal integers.
type UsageMetrics struct {
	HTTPSuccess  *float64 `json:"http_success,omitempty" gorm:"column:http_success"`
	ModelSuccess *float64 `json:"model_success,omitempty" gorm:"column:model_success"`

	Key           string     `json:"key" gorm:"column:key"`
	Name          string     `json:"name,omitempty" gorm:"column:name"`
	Last          *time.Time `json:"last,omitempty" gorm:"column:last"`
	Users         int64      `json:"users" gorm:"column:users"`
	Visitors      int64      `json:"visitors" gorm:"column:visitors"`
	NewUsers      int64      `json:"new_users" gorm:"column:new_users"`
	Views         int64      `json:"views" gorm:"column:views"`
	JSErrorUsers  int64      `json:"js_error_users" gorm:"column:js_error_users"`
	JSErrors      int64      `json:"js_errors" gorm:"column:js_errors"`
	LCP           *float64   `json:"lcp,omitempty" gorm:"column:lcp"`
	INP           *float64   `json:"inp,omitempty" gorm:"column:inp"`
	CLS           *float64   `json:"cls,omitempty" gorm:"column:cls"`
	LCPSamples    int64      `json:"lcp_samples" gorm:"column:lcp_samples"`
	INPSamples    int64      `json:"inp_samples" gorm:"column:inp_samples"`
	CLSSamples    int64      `json:"cls_samples" gorm:"column:cls_samples"`
	Requests      int64      `json:"requests" gorm:"column:requests"`
	UnknownActors int64      `json:"unknown_actors" gorm:"column:unknown_actors"`
	ClientErrors  int64      `json:"client_errors" gorm:"column:client_errors"`
	Limited       int64      `json:"limited" gorm:"column:limited"`
	ServerErrors  int64      `json:"server_errors" gorm:"column:server_errors"`
	Timeouts      int64      `json:"timeouts" gorm:"column:timeouts"`
	Affected      int64      `json:"affected" gorm:"column:affected"`
	P50           *float64   `json:"p50,omitempty" gorm:"column:p50"`
	P95           *float64   `json:"p95,omitempty" gorm:"column:p95"`
	P99           *float64   `json:"p99,omitempty" gorm:"column:p99"`
	SuccessP95    *float64   `json:"success_p95,omitempty" gorm:"column:success_p95"`
	ErrorP95      *float64   `json:"error_p95,omitempty" gorm:"column:error_p95"`
	Calls         int64      `json:"calls" gorm:"column:calls"`
	Success       int64      `json:"success" gorm:"column:success"`
	Failed        int64      `json:"failed" gorm:"column:failed"`
	Pending       int64      `json:"pending" gorm:"column:pending"`
	Unknown       int64      `json:"unknown" gorm:"column:unknown"`
	Attempts      int64      `json:"attempts" gorm:"column:attempts"`
	Sent          int64      `json:"sent" gorm:"column:sent"`
	Retries       int64      `json:"retries" gorm:"column:retries"`
	InputTokens   *int64     `json:"input_tokens,omitempty" gorm:"column:input_tokens"`
	OutputTokens  *int64     `json:"output_tokens,omitempty" gorm:"column:output_tokens"`
	CachedTokens  *int64     `json:"cached_tokens,omitempty" gorm:"column:cached_tokens"`
	Images        *int64     `json:"images,omitempty" gorm:"column:images"`
	VideoMS       *int64     `json:"video_ms,omitempty" gorm:"column:video_ms"`
	ModelP50      *float64   `json:"model_p50,omitempty" gorm:"column:model_p50"`
	ModelP95      *float64   `json:"model_p95,omitempty" gorm:"column:model_p95"`
	ModelP99      *float64   `json:"model_p99,omitempty" gorm:"column:model_p99"`
	TTFT          *float64   `json:"ttft,omitempty" gorm:"column:ttft"`
	Samples       int64      `json:"samples" gorm:"column:samples"`
	Spent         string     `json:"spent" gorm:"column:spent"`
	Settlements   int64      `json:"settlements" gorm:"column:settlements"`
	Payers        int64      `json:"payers" gorm:"column:payers"`
	Tasks         int64      `json:"tasks" gorm:"column:tasks"`
	Completed     int64      `json:"completed" gorm:"column:completed"`
	Creators      int64      `json:"creators" gorm:"column:creators"`
}

// ConsumptionCell is an exact settlement total for one Shanghai calendar day.
type ConsumptionCell struct {
	Day    string `json:"day" gorm:"column:day"`
	Spent  string `json:"spent" gorm:"column:spent"`
	Events int64  `json:"events" gorm:"column:events"`
}

// UsageEvent contains only the allowlisted fields for a platform investigation.
type UsageEvent struct {
	ID       string    `json:"id" gorm:"column:id"`
	At       time.Time `json:"at" gorm:"column:at"`
	Actor    string    `json:"actor,omitempty" gorm:"column:actor"`
	Screen   string    `json:"screen,omitempty" gorm:"column:screen"`
	Endpoint string    `json:"endpoint,omitempty" gorm:"column:endpoint"`
	Request  string    `json:"request,omitempty" gorm:"column:request"`
	Kind     string    `json:"kind" gorm:"column:kind"`
	Status   int       `json:"status,omitempty" gorm:"column:status"`
	Model    string    `json:"model,omitempty" gorm:"column:model"`
	State    string    `json:"state,omitempty" gorm:"column:state"`
	Spent    string    `json:"spent,omitempty" gorm:"column:spent"`
	Elapsed  *float64  `json:"elapsed,omitempty" gorm:"column:elapsed"`
	Attempts int64     `json:"attempts,omitempty" gorm:"column:attempts"`
	Scope    string    `json:"scope,omitempty" gorm:"column:scope"`
	Project  string    `json:"project,omitempty" gorm:"column:project"`
}

// MonitoringReport combines metrics and a single authorized page of drill-down results.
type MonitoringReport struct {
	Finance     bool   `json:"finance"`
	PeakQPS     int64  `json:"peak_qps"`
	Environment string `json:"environment"`
	ActorName   string `json:"actor_name,omitempty"`

	From        string            `json:"from"`
	To          string            `json:"to"`
	AsOf        time.Time         `json:"as_of"`
	Total       UsageMetrics      `json:"total"`
	Previous    UsageMetrics      `json:"previous"`
	Trend       []UsageMetrics    `json:"trend"`
	Rows        []UsageMetrics    `json:"rows"`
	Cells       []ConsumptionCell `json:"cells"`
	Events      []UsageEvent      `json:"events"`
	More        bool              `json:"more"`
	Dropped     uint64            `json:"dropped"`
	Queued      int               `json:"queued"`
	FirstSample *time.Time        `json:"first_sample,omitempty"`
	LastSample  *time.Time        `json:"last_sample,omitempty"`
	Publication *time.Time        `json:"publication,omitempty"`
}

var endpointPattern = regexp.MustCompile(`^(GET|POST|PUT|PATCH|DELETE|HEAD) /api/[a-zA-Z0-9_:/.*-]{1,245}$`)
var shanghai = time.FixedZone("Asia/Shanghai", 8*3600)

type activityQuery struct {
	finance                   bool
	values                    url.Values
	start, end, previous, now time.Time
	group                     string
	offset                    int
}

func parseActivity(q url.Values, now time.Time) (activityQuery, error) {
	now = now.In(shanghai)
	f := activityQuery{values: q, now: now, group: def(q.Get("group"), "actor")}
	for key, v := range q {
		if len(v) != 1 || v[0] == "" {
			return f, errFilter
		}
		x := v[0]
		switch key {
		case "group":
			if !one(x, "actor", "screen", "endpoint", "model", "scope", "project", "device", "events", "calendar") {
				return f, errFilter
			}
		case "actor", "scope", "project", "request":
			if id, err := uuid.Parse(x); err != nil || id == uuid.Nil || id.String() != x {
				return f, errFilter
			}
		case "screen":
			if !validScreen(x) && x != "unattributed" {
				return f, errFilter
			}
		case "device":
			if !one(x, "mobile", "desktop") {
				return f, errFilter
			}
		case "endpoint":
			if !endpointPattern.MatchString(x) {
				return f, errFilter
			}
		case "model", "search":
			if len(x) > 640 {
				return f, errFilter
			}
		case "domain":
			if !one(x, "traffic", "http", "usage", "credits", "models", "tasks", "all") {
				return f, errFilter
			}
		case "sort":
			if !one(x, "requests", "views", "calls", "spent", "server_errors", "last", "p95", "tasks") {
				return f, errFilter
			}
		case "year", "page", "days":
			n, err := strconv.Atoi(x)
			if err != nil || n < 0 || (key == "year" && (n < 2024 || n > now.Year() || f.group != "calendar")) || (key == "page" && n > 10000) || (key == "days" && (n < 1 || n > 31)) {
				return f, errFilter
			}
			if key == "page" {
				f.offset = n * 25
			}
		case "to":
			if _, err := time.Parse(time.DateOnly, x); err != nil {
				return f, errFilter
			}
		default:
			return f, errFilter
		}
	}
	if f.group == "calendar" {
		if q.Get("domain") != "credits" {
			return f, errFilter
		}
		for key := range q {
			if !one(key, "group", "domain", "year", "actor", "scope", "project", "model") {
				return f, errFilter
			}
		}
		year, _ := strconv.Atoi(def(q.Get("year"), strconv.Itoa(now.Year())))
		f.start = time.Date(year, 1, 1, 0, 0, 0, 0, shanghai)
		f.previous = f.start
		f.end = f.start.AddDate(1, 0, 0)
		if year == now.Year() {
			f.end = time.Date(year, now.Month(), now.Day()+1, 0, 0, 0, 0, shanghai)
		}
		return f, nil
	}
	days, _ := strconv.Atoi(def(q.Get("days"), "7"))
	to, _ := time.ParseInLocation(time.DateOnly, def(q.Get("to"), now.Format(time.DateOnly)), shanghai)
	f.start = to.AddDate(0, 0, 1-days)
	f.end = to.AddDate(0, 0, 1)
	f.previous = f.start.AddDate(0, 0, -days)
	if to.After(now) || (f.start.Before(now.AddDate(0, 0, -31)) && !one(q.Get("domain"), "credits", "usage", "models")) || to.Year() < 2000 {
		return f, errFilter
	}
	traffic := q.Has("endpoint") || q.Has("screen") || q.Has("device") || one(f.group, "endpoint", "screen", "device") || one(q.Get("domain"), "traffic", "http")
	usage := q.Has("model") || q.Has("scope") || q.Has("project") || one(f.group, "model", "scope", "project") || one(q.Get("domain"), "usage", "credits", "models", "tasks")
	device := q.Has("device") || f.group == "device"
	httpOnly := q.Has("endpoint") || f.group == "endpoint" || q.Get("domain") == "http"
	if traffic && usage || device && httpOnly || q.Get("domain") == "tasks" && (q.Has("model") || f.group == "model") {
		return f, errFilter
	}
	return f, nil
}

// @Summary Analyze authenticated activity, model usage and effective settlements
// @ID readMonitoring
// @Tags dataCenter
// @Produce json
// @Param group query string false "Grouping"
// @Param domain query string false "Fact family"
// @Param days query int false "Calendar days"
// @Param to query string false "Last day in Shanghai"
// @Param actor query string false "Actor UUID"
// @Param scope query string false "Payer UUID"
// @Param project query string false "Project UUID"
// @Param request query string false "Request UUID"
// @Param screen query string false "Screen code"
// @Param device query string false "Device category"
// @Param endpoint query string false "Method and route template"
// @Param model query string false "Model name"
// @Param year query int false "Shanghai calendar year for daily credit consumption"
// @Param search query string false "Find a group"
// @Param sort query string false "Ranking metric"
// @Param page query int false "Zero based page"
// @Success 200 {object} MonitoringReport
// @Router /api/platform/data-center/monitoring [get]
func (s Store) monitoring(c *gin.Context) {
	out, err := s.Monitoring(c.Request.Context(), identityhttp.Principal(c), c.Request.URL.Query())
	respond(c, out, err)
}

// Monitoring checks current platform authority inside the same snapshot as every read.
func (s Store) Monitoring(ctx context.Context, a identity.Principal, q url.Values) (MonitoringReport, error) {
	var out MonitoringReport
	if a.PlatformRole != "platform_admin" {
		return out, identity.ErrForbidden
	}
	f, err := parseActivity(q, s.Clock())
	if err != nil {
		return out, err
	}
	err = s.transaction(ctx, func(tx *gorm.DB) error {
		access, err := s.access(tx, a, Criteria{Scope: q.Get("scope"), Project: q.Get("project")})
		if err != nil {
			return err
		}
		f.finance = access.Finance
		// As with the annual heatmap, admins can read aggregate activity by payer.
		// Individual settlements and narrower attribution require a matching finance grant.
		if !f.finance && q.Get("domain") == "credits" && (f.group == "events" || q.Has("actor") || q.Has("model") || q.Has("project") || q.Has("request")) {
			return identity.ErrForbidden
		}
		out = MonitoringReport{Finance: f.finance, Environment: s.Environment, From: f.start.Format(time.DateOnly), To: f.end.AddDate(0, 0, -1).Format(time.DateOnly), AsOf: f.now, Trend: []UsageMetrics{}, Rows: []UsageMetrics{}, Cells: []ConsumptionCell{}, Events: []UsageEvent{}}
		if one(q.Get("domain"), "", "all", "traffic", "http") {
			if s.Activity != nil {
				out.Dropped = s.Activity.dropped.Load()
				out.Queued = len(s.Activity.events)
			}
			var bounds struct{ FirstSample, LastSample *time.Time }
			if err := tx.Model(&activity{}).Select("min(at) AS first_sample,max(at) AS last_sample").Where("environment=?", s.Environment).Scan(&bounds).Error; err != nil {
				return err
			}
			out.FirstSample, out.LastSample = bounds.FirstSample, bounds.LastSample
		}
		if one(q.Get("domain"), "", "all", "tasks") {
			var pub struct{ Publication *time.Time }
			if err := tx.Table("data_center.publication").Select("max(as_of) AS publication").Where("metric_version=?", Version).Scan(&pub).Error; err != nil {
				return err
			}
			out.Publication = pub.Publication
		}
		if err := readMonitoring(tx, f, s.Environment, &out); err != nil {
			return err
		}
		var target *uuid.UUID
		if q.Has("actor") {
			id, _ := uuid.Parse(q.Get("actor"))
			target = &id
			if err := tx.Table(`identity."user"`).Select("display_name").Where("id=? AND NOT is_delete", id).Scan(&out.ActorName).Error; err != nil {
				return err
			}
		}
		return writeReferenceAudit(tx, a.ID, target, "monitoring."+f.group)
	})
	if err != nil {
		return MonitoringReport{}, err
	}
	return out, nil
}
