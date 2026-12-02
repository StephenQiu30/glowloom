package datacenter

import (
	"math/big"
	"sort"
	"strconv"
	"strings"
	"time"
)

func task(f Fact) bool      { return one(f.Kind, "operation", "request") }
func active(f Fact) bool    { return task(f) || one(f.Kind, "manual", "collaboration") || adoption(f) }
func output(f Fact) bool    { return one(f.Kind, "output", "ai_output", "manual_result") }
func adoption(f Fact) bool  { return one(f.Kind, "adoption", "reuse", "work", "ai_work") }
func delivered(f Fact) bool { return one(f.Kind, "delivery", "work", "ai_work") }
func dimension(f Fact, d string) string {
	switch d {
	case "status":
		return f.Status
	case "organization":
		return f.OrganizationID
	case "space_type":
		return f.SpaceType
	case "ledger":
		if f.Kind == "cash" {
			return f.Currency + "/" + f.Status
		}
		return f.Status
	case "model":
		return f.ModelID
	case "actor":
		return f.ActorID
	case "scope":
		return f.ScopeID
	case "project":
		return f.ProjectID
	case "origin":
		return f.Origin
	default:
		return f.Modality
	}
}
func inside(t, start, end time.Time) bool { return !t.Before(start) && t.Before(end) }
func bucket(t time.Time, f Criteria, loc *time.Location) string {
	d := t.In(loc)
	if f.Interval == "week" {
		d = d.AddDate(0, 0, -(int(d.Weekday())+6)%7)
	}
	return d.Format(dayLayout)
}
func entity(f Fact, unit string) string {
	if unit == "project" {
		return f.ProjectID
	}
	return f.ActorID
}
func match(f Fact, metric string) (string, bool) {
	switch metric {
	case "failure", "failed":
		return f.TaskID, task(f) && f.Status == "failed"
	case "terminal":
		return f.TaskID, task(f) && one(f.Status, "success", "failed")
	case "creators":
		return f.ActorID, active(f)
	case "productive":
		return f.ProjectID, output(f)
	case "delivered":
		return f.ProjectID, delivered(f)
	case "tasks":
		return f.TaskID, task(f)
	case "outputs":
		return f.Kind + "/" + f.Key, output(f)
	case "adopted":
		return f.Kind + "/" + f.Key, adoption(f)
	case "all":
		return f.Kind + "/" + f.Key, true
	default:
		return f.Key, f.Kind == metric
	}
}
func add(sum map[string]*big.Int, key, value string) {
	n, ok := new(big.Int).SetString(value, 10)
	if !ok {
		return
	}
	if sum[key] == nil {
		sum[key] = new(big.Int)
	}
	sum[key].Add(sum[key], n)
}
func summarize(report *Report, p period, facts []Fact, first map[string]time.Time, full bool) {
	f := report.Criteria
	metric := def(f.Metric, "failure")
	report.Metrics = map[string]Pair{}
	report.Outcomes = map[string]Pair{}
	report.Groups = []Breakdown{}
	report.Trend = []Bucket{}
	report.Rows = []Fact{}
	report.Costs = []Money{}
	catalog := map[string]*Definition{}
	for _, d := range definitions {
		if d.Finance && !report.Authority.Finance {
			continue
		}
		report.Catalog = append(report.Catalog, d)
	}
	for i := range report.Catalog {
		d := &report.Catalog[i]
		catalog[d.Kind] = d
	}
	groups := map[string]Pair{}
	groupLabels := map[string]string{}
	trend := map[string]Pair{}
	keys := []string{"creators", "productive", "delivered", "failure", "tasks", "outputs", "adopted"}
	if defn := catalog[metric]; defn != nil || one(metric, "all", "terminal") {
		keys = append(keys, metric)
	}
	seen := map[[3]string]bool{}
	detailSeen := map[string]bool{}
	ledger := map[string]*big.Int{}
	priorLedger := map[string]*big.Int{}
	amounts := map[string]*big.Int{}
	costs := map[string]Money{}
	outputCounts := map[string]int{}
	accepted := map[string]bool{}
	if report.Authority.Finance {
		for _, r := range facts {
			if task(r) && inside(r.At, p.start, p.end) {
				accepted[r.TaskID] = true
			}
		}
		for _, r := range facts {
			if output(r) && accepted[r.TaskID] {
				outputCounts[r.TaskID]++
			}
		}
	}
	taskCurrencies := map[string]map[string]bool{}
	unknownCosts := 0
	for t := p.start; t.Before(p.end); t = t.AddDate(0, 0, 1) {
		trend[bucket(t, f, p.loc)] = Pair{}
	}
	for _, r := range facts {
		current := inside(r.At, p.start, p.end)
		prior := inside(r.At, p.previous, p.priorEnd)
		if !current && !prior {
			continue
		}
		if task(r) {
			v := report.Outcomes[r.Status]
			if current {
				v.Current++
			} else {
				v.Previous++
			}
			report.Outcomes[r.Status] = v
		}
		periodKey := "current"
		if prior {
			if one(r.Kind, "credits", "wallet") {
				add(priorLedger, r.Currency+"/"+r.Status, r.Amount)
			}
			periodKey = "previous"
		}
		if current {
			if d := catalog[r.Kind]; d != nil {
				d.Count++
				stamp := r.At.UTC().Format(time.RFC3339Nano)
				if d.First == "" {
					d.First = stamp
				}
				d.Last = stamp
			}
			if r.Kind == "cash" {
				add(ledger, "cash/"+r.Currency+"/"+r.Status, r.Amount)
				catalog["cash"].Available = true
			}
			if r.Kind == "credits" || r.Kind == "wallet" {
				add(ledger, r.Currency+"/"+r.Status, r.Amount)
			}

			if one(r.Kind, "purchase", "legacy_purchase") && r.Status != "not_sent" {
				currency := def(r.Currency, "unknown")
				c := costs[currency]
				c.Currency = currency
				if r.Status == "verified" && r.Currency != "" && r.Amount != "" {
					c.Verified++
					add(amounts, currency, r.Amount)
				} else {
					c.Pending++
					if r.Currency == "" {
						unknownCosts++
					}
				}
				costs[currency] = c
				if taskCurrencies[r.TaskID] == nil {
					taskCurrencies[r.TaskID] = map[string]bool{}
				}
				taskCurrencies[r.TaskID][currency] = true
			}
		}
		for _, k := range keys {
			v := report.Metrics[k]
			id, yes := match(r, k)
			index := [3]string{k, periodKey, id}
			if yes && id != "" && !seen[index] {
				seen[index] = true
				if current {
					v.Current++
				} else {
					v.Previous++
				}
			}
			if k == "failure" && task(r) && one(r.Status, "success", "failed") {
				if current {
					v.CurrentBase++
				} else {
					v.PreviousBase++
				}
			}
			report.Metrics[k] = v
		}
		group := def(dimension(r, f.Dimension), "unassigned")
		if f.Dimension == "model" && r.ModelName != "" {
			groupLabels[group] = r.ModelName
		}
		g := groups[group]
		id, yes := match(r, metric)
		base := metric == "failure" && task(r) && one(r.Status, "success", "failed")
		if yes || base {
			day := r.At
			if prior {
				offset := p.days
				if f.Compare == "weekday" {
					offset = (offset + 6) / 7 * 7
				}
				day = day.In(p.loc).AddDate(0, 0, offset)
			}
			bkey := bucket(day, f, p.loc)
			b := trend[bkey]
			for _, entry := range []struct {
				tag string
				v   *Pair
			}{{"g/" + group, &g}, {"t/" + bkey, &b}} {
				index := [3]string{entry.tag, periodKey, id}
				if yes && id != "" && !seen[index] {
					seen[index] = true
					if current {
						entry.v.Current++
					} else {
						entry.v.Previous++
					}
				}
				if base {
					if current {
						entry.v.CurrentBase++
					} else {
						entry.v.PreviousBase++
					}
				}
			}
			groups[group] = g
			trend[bkey] = b
		}
		if report.Authority.Details && periodKey == f.Period && (yes || f.Lookup != "") && (f.Group == "" || group == f.Group) && (f.Day == "" || bucket(r.At, f, p.loc) == f.Day) {
			if f.Lookup != "" && r.Key != f.Lookup && r.TaskID != f.Lookup && r.ActorID != f.Lookup && r.ProjectID != f.Lookup && r.ModelID != f.Lookup && r.ScopeID != f.Lookup && r.ArtifactKey != f.Lookup {
				continue
			}
			if f.Lookup != "" {
				id = r.Kind + "/" + r.Key
			}
			if id != "" && !detailSeen[id] {
				detailSeen[id] = true
				report.Rows = append(report.Rows, r)
			}
		}
	}
	var journeyRows []Fact
	report.Funnel, report.Cohorts, journeyRows = journey(facts, first, f, p, report.AsOf)
	var adoptionRows []Fact
	report.Adoption, report.PriorAdoption, adoptionRows = adoptionAnalysis(facts, f, p, report.AsOf)
	if one(metric, "adoption-eligible", "adoption-used", "adoption-open") {
		journeyRows = adoptionRows
	}
	if journeyMetric(metric) || one(metric, "adoption-eligible", "adoption-used", "adoption-open") {
		report.Rows = journeyRows
		sort.Slice(report.Rows, func(i, j int) bool {
			a, b := report.Rows[i], report.Rows[j]
			if !a.At.Equal(b.At) {
				return a.At.Before(b.At)
			}
			if a.Kind != b.Kind {
				return a.Kind < b.Kind
			}
			return a.Key < b.Key
		})
	}
	// Reverse the deterministic time/kind/key order before paginating a fixed publication.
	for i, j := 0, len(report.Rows)-1; i < j; i, j = i+1, j-1 {
		report.Rows[i], report.Rows[j] = report.Rows[j], report.Rows[i]
	}
	report.Total = len(report.Rows)
	if !full {
		start := min(report.Page*50, report.Total)
		report.Rows = report.Rows[start:min(start+50, report.Total)]
	}
	total := report.Metrics[metric]
	delta := total.Current - total.Previous
	for k, v := range groups {
		g := Breakdown{Key: k, Label: groupLabels[k], Pair: v}
		if delta != 0 && one(metric, "failure", "tasks", "outputs", "adopted", "terminal") {
			pct := 100 * float64(v.Current-v.Previous) / float64(delta)
			g.Contribution = &pct
		}
		report.Groups = append(report.Groups, g)
	}
	sort.Slice(report.Groups, func(i, j int) bool {
		a, b := report.Groups[i], report.Groups[j]
		if a.Current-a.Previous != b.Current-b.Previous {
			return a.Current-a.Previous > b.Current-b.Previous
		}
		return a.Key < b.Key
	})
	for k, v := range trend {
		report.Trend = append(report.Trend, Bucket{Day: k, Pair: v})
	}
	sort.Slice(report.Trend, func(i, j int) bool { return report.Trend[i].Day < report.Trend[j].Day })
	cohortOutputs := 0
	for _, n := range outputCounts {
		cohortOutputs += n
	}
	if report.Authority.Finance {
		for id := range accepted {
			if len(taskCurrencies[id]) == 0 {
				unknownCosts++
			}
		}
	}

	for k, c := range costs {
		c.Outputs = cohortOutputs
		if n := amounts[k]; n != nil {
			c.Micros = n.String()
		} else {
			c.Micros = "0"
		}
		if k != "unknown" {
			c.Pending += unknownCosts
		}
		report.Costs = append(report.Costs, c)
	}
	if unknownCosts > 0 && len(costs) == 0 {
		report.Costs = append(report.Costs, Money{Currency: "unknown", Pending: unknownCosts, Outputs: cohortOutputs})
	}
	sort.Slice(report.Costs, func(i, j int) bool { return report.Costs[i].Currency < report.Costs[j].Currency })
	if report.Authority.Finance {
		report.PriorLedger = map[string]string{}
		for k, v := range priorLedger {
			report.PriorLedger[k] = v.String()
		}
		report.Ledger = map[string]string{}
		for k, v := range ledger {
			report.Ledger[k] = v.String()
		}
	} else {
		report.Costs = nil
	}

	if report.Authority.Details {
		report.Models = modelPerformance(facts, p)
	}
	if !report.Authority.Details {
		report.PriorLedger = nil
		// Aggregate-only grants expose one coarse, canonical period. Withhold all overlapping
		// breakdowns and exact counts, including catalog coverage, to prevent subtraction.
		report.Suppressed = true
		report.Outcomes = nil
		report.Adoption = Adoption{}
		report.PriorAdoption = Adoption{}
		report.Groups = nil
		report.Trend = nil
		report.Funnel = nil
		report.Cohorts = nil
		report.Ledger = nil
		report.Costs = nil
		for i := range report.Catalog {
			d := &report.Catalog[i]
			d.First = ""
			d.Last = ""
			d.Count = 0
		}
		for k, x := range report.Metrics {
			report.Metrics[k] = Pair{x.Current / 5 * 5, x.Previous / 5 * 5, x.CurrentBase / 5 * 5, x.PreviousBase / 5 * 5}
		}
	}
}
func journeyMetric(metric string) bool {
	if one(metric, "d7-mature", "d7-returned", "d7-immature") {
		return true
	}
	for i := 0; i < 5; i++ {
		if one(metric, "stage-"+strconv.Itoa(i), "loss-"+strconv.Itoa(i)) {
			return true
		}
	}
	return false
}
func journey(rows []Fact, first map[string]time.Time, f Criteria, p period, cut time.Time) ([]Step, []Cohort, []Fact) {
	labels := []string{"具备创作条件", "首次创作或手工编辑", "获得可用产物", "实际采用", "成功交付"}
	steps := make([]Step, len(labels))
	for i, n := range labels {
		steps[i].Name = n
	}
	type progress struct {
		stage    int
		deadline time.Time
		last     Fact
		manual   bool
	}
	entities := map[string]progress{}
	starts := map[string]Fact{}
	returns := map[string]Fact{}
	selected := []Fact{}
	record := func(r Fact) {
		if f.Lookup == "" || one(f.Lookup, r.Key, r.TaskID, r.ActorID, r.ProjectID) {
			selected = append(selected, r)
		}
	}
	for _, r := range rows {
		id := entity(r, f.Unit)
		if id == "" {
			continue
		}
		state, ok := entities[id]
		eligible := f.Unit == "actor" && one(r.Kind, "registration", "member") || f.Unit == "project" && r.Kind == "project"
		if !ok && eligible && inside(r.At, p.start, p.end) {
			state = progress{stage: 1, deadline: r.At.In(p.loc).AddDate(0, 0, f.Window), last: r}
			entities[id] = state
			steps[0].Completed++
			if f.Metric == "stage-0" {
				record(r)
			}
		}
		hits := []bool{false, active(r), output(r), adoption(r), delivered(r)}
		if state.stage > 0 && r.At.Before(state.deadline) {
			// A publication is both adoption and delivery. Use the same durable receipt for both transitions.
			for state.stage < len(steps) && hits[state.stage] {
				i := state.stage
				steps[i].Completed++
				if i == 1 {
					state.manual = one(r.Kind, "manual", "collaboration")
				}
				if state.manual {
					steps[i].Manual++
				}
				state.stage++
				state.last = r
				entities[id] = state
				if f.Metric == "stage-"+strconv.Itoa(i) {
					record(r)
				}
			}
		}
		if t, ok := first[id]; ok && active(r) {
			if _, found := starts[id]; !found && r.At.Equal(t) {
				starts[id] = r
			}
			if _, found := returns[id]; !found && r.At.In(p.loc).Format(dayLayout) == t.In(p.loc).AddDate(0, 0, 7).Format(dayLayout) {
				returns[id] = r
			}
		}
	}
	steps[0].Entered = steps[0].Completed
	for i := 1; i < len(steps); i++ {
		steps[i].Entered = steps[i-1].Completed
	}
	for _, s := range entities {
		if s.stage >= len(steps) {
			continue
		}
		if cut.Before(s.deadline) {
			steps[s.stage].Pending++
		} else {
			steps[s.stage].Lost++
			if f.Metric == "loss-"+strconv.Itoa(s.stage) {
				record(s.last)
			}
		}
	}
	cohorts := map[string]Cohort{}
	weekFilter := f.Group
	weekly := f
	weekly.Interval = "week"
	for id, t := range first {
		if !inside(t, p.start, p.end) {
			continue
		}
		week := bucket(t, weekly, p.loc)
		c := cohorts[week]
		c.Week = week
		day, _ := time.ParseInLocation(dayLayout, t.In(p.loc).Format(dayLayout), p.loc)
		matchWeek := weekFilter == "" || week == weekFilter
		if day.AddDate(0, 0, 8).After(cut) {
			c.Immature++
			if f.Metric == "d7-immature" && matchWeek {
				record(starts[id])
			}
		} else {
			c.Mature++
			if f.Metric == "d7-mature" && matchWeek {
				record(starts[id])
			}
			if r, ok := returns[id]; ok {
				c.Returned++
				if f.Metric == "d7-returned" && matchWeek {
					record(r)
				}
			}
		}
		cohorts[week] = c
	}
	out := []Cohort{}
	for _, c := range cohorts {
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool { return strings.Compare(out[i].Week, out[j].Week) < 0 })
	return steps, out, selected
}
