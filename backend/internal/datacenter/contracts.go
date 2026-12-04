package datacenter

import (
	"errors"
	"net/url"
	"strconv"
	"time"

	"github.com/google/uuid"
)

var errFilter = errors.New("invalid report filter")
var errExpired = errors.New("expired report")
var errCapacity = errors.New("report capacity exceeded")
var errPending = errors.New("report not published")

// Version identifies the calculation rules used by a publication.
const Version = "dc-1"
const dayLayout = "2006-01-02"

// Criteria captures the time, audience and selection shared by a report and its receipts.
type Criteria struct {
	Organization string `json:"organization,omitempty"`
	SpaceType    string `json:"space_type,omitempty"`
	From         string `json:"from"`
	To           string `json:"to"`
	Zone         string `json:"zone"`
	Compare      string `json:"compare"`
	Scope        string `json:"scope,omitempty"`
	Project      string `json:"project,omitempty"`
	Model        string `json:"model,omitempty"`
	Origin       string `json:"origin,omitempty"`
	Modality     string `json:"modality,omitempty"`
	Dimension    string `json:"dimension"`
	Unit         string `json:"unit"`
	Window       int    `json:"window"`
	Interval     string `json:"interval"`
	Metric       string `json:"metric,omitempty"`
	Group        string `json:"group,omitempty"`
	Day          string `json:"day,omitempty"`
	Period       string `json:"period,omitempty"`
	Lookup       string `json:"lookup,omitempty"`
} // @name DataCenterCriteria
type period struct {
	start, end, previous, priorEnd time.Time
	days                           int
	comparisonOffset               int
	loc                            *time.Location
}

func one(v string, values ...string) bool {
	for _, x := range values {
		if v == x {
			return true
		}
	}
	return false
}
func def(s, d string) string {
	if s == "" {
		return d
	}
	return s
}
func parse(q url.Values, asOf time.Time) (Criteria, period, error) {
	f := Criteria{Organization: q.Get("organization"), SpaceType: q.Get("space_type"), From: q.Get("from"), To: q.Get("to"), Zone: def(q.Get("zone"), "Asia/Shanghai"), Compare: def(q.Get("compare"), "previous"), Scope: q.Get("scope"), Project: q.Get("project"), Model: q.Get("model"), Origin: q.Get("origin"), Modality: q.Get("modality"), Dimension: def(q.Get("dimension"), "model"), Unit: def(q.Get("unit"), "actor"), Interval: def(q.Get("interval"), "day"), Metric: q.Get("metric"), Group: q.Get("group"), Day: q.Get("day"), Period: def(q.Get("period"), "current"), Lookup: q.Get("lookup")}
	var p period
	for _, v := range []string{f.Scope, f.Project, f.Model, f.Organization} {
		if v != "" {
			if _, e := uuid.Parse(v); e != nil {
				return f, p, errFilter
			}
		}
	}
	if f.Lookup != "" && len(f.Lookup) > 100 || len(f.Group) > 160 || len(f.Origin) > 80 || len(f.Modality) > 80 {
		return f, p, errFilter
	}
	f.Window, _ = strconv.Atoi(def(q.Get("window"), "7"))
	if !one(f.SpaceType, "", "team", "personal") || !one(f.Dimension, "status", "organization", "space_type", "ledger", "model", "scope", "project", "actor", "origin", "modality") || !one(f.Unit, "project", "actor") || !one(f.Compare, "previous", "weekday") || !one(f.Interval, "day", "week") || !one(f.Period, "current", "previous") || f.Window < 1 || f.Window > 30 {
		return f, p, errFilter
	}
	if !one(f.Zone, "Asia/Shanghai", "UTC", "America/Los_Angeles", "Europe/London") {
		return f, p, errFilter
	}
	loc, e := time.LoadLocation(f.Zone)
	if e != nil {
		return f, p, e
	}
	p.loc = loc
	now := asOf.In(loc)
	f.To = def(f.To, now.Format(dayLayout))
	endDay, e := time.ParseInLocation(dayLayout, f.To, loc)
	if e != nil || endDay.After(now) {
		return f, p, errFilter
	}
	f.From = def(f.From, endDay.AddDate(0, 0, -6).Format(dayLayout))
	start, e := time.ParseInLocation(dayLayout, f.From, loc)
	if e != nil || start.After(endDay) || endDay.After(start.AddDate(0, 0, 92)) {
		return f, p, errFilter
	}
	p.start = start
	p.end = endDay.AddDate(0, 0, 1)
	if now.Before(p.end) {
		p.end = now
	}
	for t := start; !t.After(endDay); t = t.AddDate(0, 0, 1) {
		p.days++
	}
	p.comparisonOffset = p.days
	if f.Compare == "weekday" {
		p.comparisonOffset = (p.days + 6) / 7 * 7
	}
	p.previous = p.start.AddDate(0, 0, -p.comparisonOffset)
	p.priorEnd = p.end.AddDate(0, 0, -p.comparisonOffset)
	if f.Day != "" {
		if _, e = time.ParseInLocation(dayLayout, f.Day, loc); e != nil {
			return f, p, errFilter
		}
	}
	return f, p, nil
}

// Fact contains only the allowlisted fields of one versioned business receipt.
type Fact struct {
	ArtifactKey    string    `json:"artifact,omitempty"`
	OrganizationID string    `json:"organization,omitempty"`
	SpaceType      string    `json:"space_type,omitempty"`
	ModelName      string    `json:"model_name,omitempty"`
	Kind           string    `json:"kind"`
	Key            string    `json:"key"`
	At             time.Time `json:"at"`
	ScopeID        string    `json:"scope,omitempty"`
	ProjectID      string    `json:"project,omitempty"`
	ActorID        string    `json:"actor,omitempty"`
	TaskID         string    `json:"task,omitempty"`
	ModelID        string    `json:"model,omitempty"`
	Origin         string    `json:"origin,omitempty"`
	Modality       string    `json:"modality,omitempty"`
	Status         string    `json:"status,omitempty"`
	Currency       string    `json:"currency,omitempty"`
	Amount         string    `json:"amount,omitempty"`
} // @name DataCenterFact
// Authority describes the effective audience and independently checked capabilities.
type Authority struct {
	Organization string `json:"organization,omitempty"`
	Scope        string `json:"scope,omitempty"`
	Project      string `json:"project,omitempty"`
	Details      bool   `json:"details"`
	Finance      bool   `json:"finance"`
	Exportable   bool   `json:"exportable"`
} // @name DataCenterAuthority
// Pair contains both comparable counts and their terminal denominators.
type Pair struct {
	Current      int `json:"current"`
	Previous     int `json:"previous"`
	CurrentBase  int `json:"current_base"`
	PreviousBase int `json:"previous_base"`
} // @name DataCenterPair
// Breakdown describes one dimension value in the same accepted cohorts.
type Breakdown struct {
	Label string `json:"label,omitempty"`
	Key   string `json:"key"`
	Pair
	Contribution *float64 `json:"contribution,omitempty"`
} // @name DataCenterBreakdown
// Bucket holds two aligned observations in the business timezone.
type Bucket struct {
	Day string `json:"day"`
	Pair
} // @name DataCenterBucket
// Step counts unique entities entering and completing a funnel stage.
type Step struct {
	Lost      int    `json:"lost"`
	Pending   int    `json:"pending"`
	Manual    int    `json:"manual"`
	Name      string `json:"name"`
	Entered   int    `json:"entered"`
	Completed int    `json:"completed"`
} // @name DataCenterStep
// Cohort records mature and immature entities by first activity week.
type Cohort struct {
	Week     string `json:"week"`
	Mature   int    `json:"mature"`
	Returned int    `json:"returned"`
	Immature int    `json:"immature"`
} // @name DataCenterCohort
// Money keeps verified procurement in the original currency and integer micro units.
type Money struct {
	Currency string `json:"currency"`
	Micros   string `json:"micros"`
	Outputs  int    `json:"outputs"`
	Verified int    `json:"verified"`
	Pending  int    `json:"pending"`
} // @name DataCenterMoney
// Definition identifies the authoritative source, ownership, grain and visible coverage.
type Definition struct {
	HistoryFrom string `json:"history_from,omitempty"`
	Kind        string `json:"kind"`
	Domain      string `json:"domain"`
	Name        string `json:"name"`
	Source      string `json:"source"`
	Rule        string `json:"rule"`
	KeyField    string `json:"key_field"`
	TimeField   string `json:"time_field"`
	Owner       string `json:"owner"`
	Available   bool   `json:"available"`
	Finance     bool   `json:"finance"`
	First       string `json:"first,omitempty"`
	Last        string `json:"last,omitempty"`
	Count       int    `json:"count"`
} // @name DataCenterDefinition
// ModelPerformance compares terminal durations and counts retries within the accepted cohort.
type ModelPerformance struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Tasks       int    `json:"tasks"`
	Attempts    int    `json:"attempts"`
	Retried     int    `json:"retried"`
	Timed       int    `json:"timed"`
	P95         *int64 `json:"p95,omitempty"`
	PreviousP95 *int64 `json:"previous_p95,omitempty"`
} // @name DataCenterModelPerformance
// Adoption counts unique eligible outputs and the ones adopted within the observation window.
type Adoption struct {
	Eligible  int `json:"eligible"`
	Adopted   int `json:"adopted"`
	Observing int `json:"observing"`
} // @name DataCenterAdoption
// OutputDay counts verified creations in a report bucket by media type.
type OutputDay struct {
	Day   string `json:"day"`
	Image int    `json:"image"`
	Video int    `json:"video"`
	Text  int    `json:"text"`
	Audio int    `json:"audio"`
} // @name DataCenterOutputDay

// ExecutionStats measures delivered creations and observed Skill use in the same snapshot.
type ExecutionStats struct {
	Outputs     []Breakdown `json:"outputs"`
	OutputTrend []OutputDay `json:"output_trend"`
	SkillCalls  []Breakdown `json:"skill_calls"`
	SkillTotal  Pair        `json:"skill_total"`
	SkillTrend  []Bucket    `json:"skill_trend"`
} // @name DataCenterExecutionStats

// Report is a permission-scoped read of one immutable publication.
type Report struct {
	Execution     *ExecutionStats `json:"execution,omitempty"`
	Adoption      Adoption        `json:"adoption"`
	PriorAdoption Adoption        `json:"prior_adoption"`
	Outcomes      map[string]Pair `json:"outcomes,omitempty"`

	ServerTime  time.Time          `json:"server_time"`
	Models      []ModelPerformance `json:"models"`
	PriorLedger map[string]string  `json:"prior_ledger,omitempty"`

	Generation  int64             `json:"generation"`
	Version     string            `json:"version"`
	AsOf        time.Time         `json:"as_of"`
	Environment string            `json:"environment"`
	Criteria    Criteria          `json:"criteria"`
	Authority   Authority         `json:"authority"`
	PriorFrom   time.Time         `json:"prior_from"`
	PriorTo     time.Time         `json:"prior_to"`
	Suppressed  bool              `json:"suppressed"`
	Metrics     map[string]Pair   `json:"metrics"`
	Groups      []Breakdown       `json:"groups"`
	Trend       []Bucket          `json:"trend"`
	Funnel      []Step            `json:"funnel"`
	Cohorts     []Cohort          `json:"cohorts"`
	Costs       []Money           `json:"costs"`
	Ledger      map[string]string `json:"ledger,omitempty"`
	Catalog     []Definition      `json:"catalog"`
	Rows        []Fact            `json:"rows"`
	Total       int               `json:"total"`
	Page        int               `json:"page"`
} // @name DataCenterReport
// Reference is the expiring identifier for a saved view or an export.
type Reference struct {
	ID         string    `json:"id"`
	Purpose    string    `json:"purpose"`
	Criteria   Criteria  `json:"criteria"`
	Generation int64     `json:"generation"`
	ExpiresAt  time.Time `json:"expires_at"`
} // @name DataCenterReference
// ReferenceRequest binds a requested view or export to the selected publication.
type ReferenceRequest struct {
	Purpose    string   `json:"purpose" binding:"required"`
	Criteria   Criteria `json:"criteria" binding:"required"`
	Generation int64    `json:"generation" binding:"required"`
} // @name DataCenterReferenceRequest
// ExportFile returns the exact CSV bytes and row count of an authorized download.
type ExportFile struct {
	Filename string `json:"filename"`
	CSV      string `json:"csv"`
	Count    int    `json:"count"`
} // @name DataCenterExportFile
