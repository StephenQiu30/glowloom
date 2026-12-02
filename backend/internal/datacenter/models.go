package datacenter

import (
	"sort"
	"strconv"
)

// modelPerformance attributes retries and terminal durations to the accepted task cohort.
func modelPerformance(facts []Fact, p period) []ModelPerformance {
	type sample struct {
		stats             ModelPerformance
		current, previous []int64
	}
	groups := map[string]*sample{}
	tasks := map[string]string{}
	attempts := map[string]int{}
	for _, r := range facts {
		current := inside(r.At, p.start, p.end)
		prior := inside(r.At, p.previous, p.priorEnd)
		if !current && !prior {
			continue
		}
		if !task(r) && !one(r.Kind, "timing", "operation_timing") {
			continue
		}
		key := def(r.ModelID, "unassigned")
		g := groups[key]
		if g == nil {
			g = &sample{stats: ModelPerformance{Key: key, Label: r.ModelName}}
			groups[key] = g
		}
		if task(r) {
			if current {
				g.stats.Tasks++
				tasks[r.TaskID] = key
			}
			continue
		}
		ms, e := strconv.ParseInt(r.Amount, 10, 64)
		if e != nil || ms < 0 {
			continue
		}
		if current {
			g.current = append(g.current, ms)
		} else {
			g.previous = append(g.previous, ms)
		}
	}
	for _, r := range facts {
		if one(r.Kind, "attempt", "legacy_attempt") {
			if _, ok := tasks[r.TaskID]; ok {
				attempts[r.TaskID]++
			}
		}
	}
	for id, n := range attempts {
		g := groups[tasks[id]]
		g.stats.Attempts += n
		if n > 1 {
			g.stats.Retried++
		}
	}
	percentile := func(xs []int64) *int64 {
		if len(xs) == 0 {
			return nil
		}
		sort.Slice(xs, func(i, j int) bool { return xs[i] < xs[j] })
		return &xs[(len(xs)*95+99)/100-1]
	}
	out := make([]ModelPerformance, 0, len(groups))
	for _, g := range groups {
		g.stats.Timed = len(g.current)
		g.stats.P95 = percentile(g.current)
		g.stats.PreviousP95 = percentile(g.previous)
		out = append(out, g.stats)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Tasks != out[j].Tasks {
			return out[i].Tasks > out[j].Tasks
		}
		return out[i].Key < out[j].Key
	})
	return out
}
