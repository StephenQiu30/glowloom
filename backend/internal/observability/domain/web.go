package domain

import (
	"regexp"
	"runtime/debug"
	"time"

	"github.com/google/uuid"
)

var revisionPattern = regexp.MustCompile(`^[0-9a-f]{7,64}$`)

// SafeRelease accepts only revision identifiers suitable for public diagnostics.
func SafeRelease(s string) string {
	if revisionPattern.MatchString(s) {
		return s
	}
	return ""
}

// BuildRevision returns the safe VCS revision embedded in this executable, when available.
func BuildRevision() string {
	if info, ok := debug.ReadBuildInfo(); ok {
		for _, setting := range info.Settings {
			if setting.Key == "vcs.revision" {
				return SafeRelease(setting.Value)
			}
		}
	}
	return ""
}

// WebReceipt is the entire allowlisted payload accepted from the BFF.
type WebReceipt struct {
	ID       uuid.UUID  `json:"id"`
	Request  uuid.UUID  `json:"request"`
	At       time.Time  `json:"at"`
	Status   int        `json:"status"`
	Duration int64      `json:"duration"`
	Dropped  int64      `json:"dropped"`
	Instance *uuid.UUID `json:"instance,omitempty"`
	Release  string     `json:"release,omitempty"`
}

// Valid checks timestamps, release identity and bounded counters at ingestion.
func (r WebReceipt) Valid(now time.Time) bool {
	return r.ID != uuid.Nil && r.Request != uuid.Nil && r.Status >= 100 && r.Status <= 599 && r.Duration >= 0 && r.Duration <= 86400000 && r.Dropped >= 0 && r.Dropped <= 2147483647 && r.Release == SafeRelease(r.Release) && !r.At.Before(now.Add(-Retention)) && !r.At.After(now.Add(time.Second))
}

// RequestEvent is the allowlisted record on the environment's diagnostic topic.
type RequestEvent struct {
	WebReceipt
	Source   string `json:"source"`
	Location string `json:"location,omitempty"`
	Trace    string `json:"trace,omitempty"`
	Panic    bool   `json:"panic,omitempty"`
}

var requestRoute = regexp.MustCompile(`^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|TRACE|CONNECT|OTHER) (unmatched|/[a-zA-Z0-9_:/.*-]{0,190})$`)

// SafeFields strips free-form text and source-inappropriate metadata before transport and indexing.
func (e RequestEvent) SafeFields() RequestEvent {
	if e.Source != "backend" || !requestRoute.MatchString(e.Location) {
		e.Location = ""
	}
	if e.Source != "backend" || !tracePattern.MatchString(e.Trace) {
		e.Trace = ""
	}
	if e.Source != "backend" {
		e.Panic = false
	}
	return e
}
