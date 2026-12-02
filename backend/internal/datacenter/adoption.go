package datacenter

import "time"

// adoptionAnalysis follows the stable output identity through uses and publications.
// Multiple references to the same output count once within its observation window.
func adoptionAnalysis(rows []Fact, f Criteria, p period, cut time.Time) (Adoption, Adoption, []Fact) {
	type outcome struct {
		receipt Fact
		used    bool
	}
	outputs := map[string]outcome{}
	// The first durable result defines the observation cohort when an asset has multiple receipts.
	for _, r := range rows {
		if !output(r) || r.ArtifactKey == "" {
			continue
		}
		if _, found := outputs[r.ArtifactKey]; !found {
			outputs[r.ArtifactKey] = outcome{receipt: r}
		}
	}
	for _, r := range rows {
		if !adoption(r) && r.Kind != "delivery" {
			continue
		}
		o, ok := outputs[r.ArtifactKey]
		if !ok || o.used || !inside(r.At, o.receipt.At, o.receipt.At.In(p.loc).AddDate(0, 0, f.Window)) {
			continue
		}
		o.used = true
		outputs[r.ArtifactKey] = o
	}
	var current, prior Adoption
	selected := []Fact{}
	for _, o := range outputs {
		r := o.receipt
		stat := &current
		which := "current"
		if !inside(r.At, p.start, p.end) {
			if !inside(r.At, p.previous, p.priorEnd) {
				continue
			}
			stat = &prior
			which = "previous"
		}
		mature := !r.At.In(p.loc).AddDate(0, 0, f.Window).After(cut)
		if !mature {
			stat.Observing++
		} else {
			stat.Eligible++
			if o.used {
				stat.Adopted++
			}
		}
		wanted := f.Metric == "adoption-open" && !mature || f.Metric == "adoption-eligible" && mature || f.Metric == "adoption-used" && mature && o.used
		if wanted && which == f.Period && (f.Lookup == "" || one(f.Lookup, r.ArtifactKey, r.Key, r.TaskID, r.ProjectID, r.ActorID)) {
			selected = append(selected, r)
		}
	}
	return current, prior, selected
}
