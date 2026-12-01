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
	ID, Request       uuid.UUID
	At                time.Time
	Status            int
	Duration, Dropped int64
	Instance          *uuid.UUID
	Release           string
}

// Valid checks timestamps, release identity and bounded counters at ingestion.
func (r WebReceipt) Valid(now time.Time) bool {
	return r.ID != uuid.Nil && r.Request != uuid.Nil && r.Status >= 100 && r.Status <= 599 && r.Duration >= 0 && r.Duration <= 86400000 && r.Dropped >= 0 && r.Dropped <= 2147483647 && r.Release == SafeRelease(r.Release) && !r.At.Before(now.Add(-Retention)) && !r.At.After(now.Add(time.Second))
}
