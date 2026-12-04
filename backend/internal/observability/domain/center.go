package domain

import (
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Retention bounds replay and access to diagnostic events.
const Retention = 7 * 24 * time.Hour

// Sources lists the identities accepted by diagnostic filters.
var Sources = []string{"backend", "web", "gateway", "worker", "media", "provider", "agent", "canvas", "infra", "audit"}

// ErrConflict signals a stale revision or insufficient recovery evidence.
var ErrConflict = errors.New("investigation revision or recovery evidence changed")
var safeKeyword = regexp.MustCompile(`^[a-zA-Z0-9./:_ -]{1,80}$`)

// CenterFilter describes an environment-scoped interval and safe search conditions.
type CenterFilter struct {
	MinMS                                                   int64
	From, To                                                time.Time
	Environment, Lookup, Service, Outcome, Group, Q, Cursor string
}

// ParseCenterFilter rejects ambiguous identifiers, unknown fields and unbounded time windows.
func ParseCenterFilter(v url.Values, now time.Time) (CenterFilter, error) {
	f := CenterFilter{From: now.UTC().Add(-24 * time.Hour), To: now.UTC()}
	for k, x := range v {
		if len(x) != 1 || x[0] == "" {
			return f, ErrInvalidFilter
		}
		val := x[0]
		switch k {
		case "from", "to":
			t, e := time.Parse(time.RFC3339Nano, val)
			if e != nil {
				return f, ErrInvalidFilter
			}
			if k == "from" {
				f.From = t.UTC()
			} else {
				f.To = t.UTC()
			}
		case "environment":
			if !safeKeyword.MatchString(val) {
				return f, ErrInvalidFilter
			}
			f.Environment = val
		case "lookup":
			id, e := uuid.Parse(val)
			validUUID := e == nil && id != uuid.Nil && id.String() == strings.ToLower(val)
			validTrace := tracePattern.MatchString(val) && val != strings.Repeat("0", 32)
			if !validUUID && !validTrace {
				return f, ErrInvalidFilter
			}
			f.Lookup = strings.ToLower(val)
		case "service":
			if !slices.Contains(Sources, val) {
				return f, ErrInvalidFilter
			}
			f.Service = val
		case "outcome":
			if !slices.Contains([]string{"ok", "info", "warn", "error", "timeout", "unknown", "pending"}, val) {
				return f, ErrInvalidFilter
			}
			f.Outcome = val
		case "group":
			if !tracePattern.MatchString(val) {
				return f, ErrInvalidFilter
			}
			f.Group = val
		case "min_ms":
			n, e := strconv.ParseInt(val, 10, 64)
			if e != nil || n < 1 || n > 86400000 {
				return f, ErrInvalidFilter
			}
			f.MinMS = n
		case "q":
			if !safeKeyword.MatchString(val) {
				return f, ErrInvalidFilter
			}
			f.Q = strings.ToLower(val)
		case "cursor":
			if len(val) > 4096 {
				return f, ErrInvalidFilter
			}
			f.Cursor = val
		default:
			return f, ErrInvalidFilter
		}
	}
	if v.Has("from") != v.Has("to") || !f.To.After(f.From) || f.To.Sub(f.From) > Retention || f.To.After(now.Add(time.Second)) {
		return f, ErrInvalidFilter
	}
	return f, nil
}

// CenterEvent contains only fields permitted in diagnostic views.
type CenterEvent struct {
	AttemptNumber *int      `json:"attempt_number,omitempty"`
	InstanceID    string    `json:"instance_id,omitempty"`
	ReleaseID     string    `json:"release_id,omitempty"`
	Seq           int64     `json:"seq" binding:"required"`
	OccurredAt    time.Time `json:"occurred_at" binding:"required"`
	Service       string    `json:"service" binding:"required"`
	Operation     string    `json:"operation" binding:"required"`
	Outcome       string    `json:"outcome" binding:"required"`
	TaskID        string    `json:"task_id,omitempty"`
	RequestID     string    `json:"request_id,omitempty"`
	RunID         string    `json:"run_id,omitempty"`
	AttemptID     string    `json:"attempt_id,omitempty"`
	TraceID       string    `json:"trace_id,omitempty"`
	DurationMS    *int64    `json:"duration_ms,omitempty"`
	Location      string    `json:"location,omitempty"`
	StatusCode    *int      `json:"status_code,omitempty"`
}

// CenterIssue groups observed failures and distinguishes event, attempt and task counts.
type CenterIssue struct {
	Fingerprint string    `json:"fingerprint" binding:"required"`
	Service     string    `json:"service" binding:"required"`
	Operation   string    `json:"operation" binding:"required"`
	Outcome     string    `json:"outcome" binding:"required"`
	Events      int64     `json:"events" binding:"required"`
	Tasks       int64     `json:"tasks" binding:"required"`
	Attempts    int64     `json:"attempts" binding:"required"`
	FirstAt     time.Time `json:"first_at" binding:"required"`
	LastAt      time.Time `json:"last_at" binding:"required"`
	Sample      string    `json:"sample,omitempty"`
	Comparison  string    `json:"comparison,omitempty"`
	OwnerID     string    `json:"owner_id,omitempty"`
	State       string    `json:"state" binding:"required"`
	Revision    int64     `json:"revision" binding:"required"`
}

// CenterSource describes collection health and the latest visible indexed event.
type CenterSource struct {
	Service   string     `json:"service" binding:"required"`
	Status    string     `json:"status" binding:"required"`
	CheckedAt *time.Time `json:"checked_at,omitempty"`
	IndexedAt *time.Time `json:"indexed_at,omitempty"`
	Drops     int64      `json:"drops" binding:"required"`
}

// CenterAlert records the observed numerator and denominator of a completed rule window.
type CenterAlert struct {
	Fingerprint string    `json:"fingerprint" binding:"required"`
	FromTime    time.Time `json:"from_time" binding:"required"`
	ToTime      time.Time `json:"to_time" binding:"required"`
	Failed      int64     `json:"failed" binding:"required"`
	Total       int64     `json:"total" binding:"required"`
}

// CenterAction records a transition and the traffic used to verify recovery.
type CenterAction struct {
	Action            string     `json:"action" binding:"required"`
	At                time.Time  `json:"at" binding:"required"`
	ActorID           string     `json:"actor_id" binding:"required"`
	ObservedFrom      *time.Time `json:"observed_from,omitempty"`
	ObservedTo        *time.Time `json:"observed_to,omitempty"`
	Successes         *int       `json:"successes,omitempty"`
	RequiredSuccesses *int       `json:"required_successes,omitempty"`
}

// CenterSlowPair identifies the slowest observed step and a faster successful peer in the same route.
type CenterSlowPair struct {
	Sample     string `json:"sample" binding:"required"`
	Comparison string `json:"comparison,omitempty"`
	Operation  string `json:"operation" binding:"required"`
}

// CenterBucket counts matching events within one fixed time bucket.
type CenterBucket struct {
	Start   time.Time `json:"start" binding:"required"`
	Service string    `json:"service" binding:"required"`
	Outcome string    `json:"outcome" binding:"required"`
	Events  int64     `json:"events" binding:"required"`
}

// CenterAnalysis summarizes events matching the full investigation window.
type CenterAnalysis struct {
	IntervalSeconds int            `json:"interval_seconds" binding:"required"`
	Buckets         []CenterBucket `json:"buckets" binding:"required"`
}

// CenterPage binds investigation views to a fixed query interval.
type CenterPage struct {
	Analysis     *CenterAnalysis `json:"analysis,omitempty"`
	Slow         *CenterSlowPair `json:"slow,omitempty"`
	History      []CenterAction  `json:"history,omitempty"`
	Anchor       string          `json:"anchor,omitempty"`
	Alerts       []CenterAlert   `json:"alerts,omitempty"`
	Role         string          `json:"role" binding:"required"`
	Environment  string          `json:"environment" binding:"required"`
	From         time.Time       `json:"from" binding:"required"`
	To           time.Time       `json:"to" binding:"required"`
	RetainedFrom time.Time       `json:"retained_from" binding:"required"`
	Events       []CenterEvent   `json:"events" binding:"required"`
	Issues       []CenterIssue   `json:"issues" binding:"required"`
	Sources      []CenterSource  `json:"sources" binding:"required"`
	Cursor       string          `json:"cursor,omitempty"`
}

// CenterCommand applies a transition against the revision the operator saw.
type CenterCommand struct {
	Group    string `json:"group" binding:"required"`
	State    string `json:"state" binding:"required"`
	Revision int64  `json:"revision"`
}

// Valid accepts only supported transitions and fingerprint values.
func (c CenterCommand) Valid() bool {
	return tracePattern.MatchString(c.Group) && c.Revision >= 0 && slices.Contains([]string{"investigating", "verifying", "resolved"}, c.State)
}

// CenterCallSummary aggregates request volumes and latency percentiles across visible services.
type CenterCallSummary struct {
	TotalCalls     int64    `json:"total_calls" binding:"required"`
	OkCalls        int64    `json:"ok_calls" binding:"required"`
	ErrorCalls     int64    `json:"error_calls" binding:"required"`
	TimeoutCalls   int64    `json:"timeout_calls" binding:"required"`
	WarnCalls      int64    `json:"warn_calls" binding:"required"`
	ActiveServices int      `json:"active_services" binding:"required"`
	AvgDurationMS  *float64 `json:"avg_duration_ms,omitempty"`
	P95DurationMS  *float64 `json:"p95_duration_ms,omitempty"`
}

// CenterCallBucket summarizes call volume, failure count and latency within one time bucket.
type CenterCallBucket struct {
	Start         time.Time `json:"start" binding:"required"`
	Total         int64     `json:"total" binding:"required"`
	Ok            int64     `json:"ok" binding:"required"`
	Error         int64     `json:"error" binding:"required"`
	Timeout       int64     `json:"timeout" binding:"required"`
	AvgDurationMS *float64  `json:"avg_duration_ms,omitempty"`
	P95DurationMS *float64  `json:"p95_duration_ms,omitempty"`
}

// CenterCallServiceStat aggregates call volume, errors and latency per service.
type CenterCallServiceStat struct {
	Service       string   `json:"service" binding:"required"`
	Calls         int64    `json:"calls" binding:"required"`
	OkCalls       int64    `json:"ok_calls" binding:"required"`
	ErrorCalls    int64    `json:"error_calls" binding:"required"`
	TimeoutCalls  int64    `json:"timeout_calls" binding:"required"`
	AvgDurationMS *float64 `json:"avg_duration_ms,omitempty"`
	P95DurationMS *float64 `json:"p95_duration_ms,omitempty"`
}

// CenterCallEndpointStat aggregates call volume and latency per service operation and route location.
type CenterCallEndpointStat struct {
	Service       string    `json:"service" binding:"required"`
	Operation     string    `json:"operation" binding:"required"`
	Location      string    `json:"location" binding:"required"`
	Calls         int64     `json:"calls" binding:"required"`
	OkCalls       int64     `json:"ok_calls" binding:"required"`
	ErrorCalls    int64     `json:"error_calls" binding:"required"`
	TimeoutCalls  int64     `json:"timeout_calls" binding:"required"`
	AvgDurationMS *float64  `json:"avg_duration_ms,omitempty"`
	P95DurationMS *float64  `json:"p95_duration_ms,omitempty"`
	LastSeenAt    time.Time `json:"last_seen_at" binding:"required"`
}

// CenterCallStatusStat breaks down call outcomes and HTTP status classes.
type CenterCallStatusStat struct {
	Bucket  string `json:"bucket" binding:"required"`
	Outcome string `json:"outcome" binding:"required"`
	Calls   int64  `json:"calls" binding:"required"`
}

// CenterCallAnalytics summarizes API and service calls across the selected observability window.
type CenterCallAnalytics struct {
	Role            string                   `json:"role" binding:"required"`
	Environment     string                   `json:"environment" binding:"required"`
	From            time.Time                `json:"from" binding:"required"`
	To              time.Time                `json:"to" binding:"required"`
	RetainedFrom    time.Time                `json:"retained_from" binding:"required"`
	IntervalSeconds int                      `json:"interval_seconds" binding:"required"`
	Summary         CenterCallSummary        `json:"summary" binding:"required"`
	Timeline        []CenterCallBucket       `json:"timeline" binding:"required"`
	Services        []CenterCallServiceStat  `json:"services" binding:"required"`
	Endpoints       []CenterCallEndpointStat `json:"endpoints" binding:"required"`
	StatusCodes     []CenterCallStatusStat   `json:"status_codes" binding:"required"`
}
