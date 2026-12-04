package datacenter

import (
	"sort"
	"strings"
)

func executionStats(facts []Fact, f Criteria, p period) *ExecutionStats {
	stats := &ExecutionStats{Outputs: []Breakdown{}, OutputTrend: []OutputDay{}, SkillCalls: []Breakdown{}, SkillTrend: []Bucket{}}
	outputs := map[string]Pair{}
	skills := map[string]Pair{}
	outputDays := map[string]OutputDay{}
	skillDays := map[string]Pair{}
	seen := map[[3]string]bool{}
	for t := p.start; t.Before(p.end); t = t.AddDate(0, 0, 1) {
		day := bucket(t, f, p.loc)
		outputDays[day] = OutputDay{Day: day}
		skillDays[day] = Pair{}
	}
	for _, fact := range facts {
		if !one(fact.Kind, "output", "ai_output", "agent_text", "skill_call") {
			continue
		}
		at := fact.At.In(p.loc)
		current := inside(at, p.start, p.end)
		prior := inside(at, p.previous, p.priorEnd)
		if !current && !prior {
			continue
		}
		// Overlapping daylight-saving comparison windows still count each period separately.
		for _, isCurrent := range []bool{true, false} {
			if isCurrent && !current || !isCurrent && !prior {
				continue
			}
			aligned := at
			periodKey := "current"
			if !isCurrent {
				periodKey = "previous"
				aligned = at.AddDate(0, 0, p.comparisonOffset)
			}
			day := bucket(aligned, f, p.loc)
			if fact.Kind == "skill_call" {
				if fact.ArtifactKey == "" {
					continue
				}
				skills[fact.ArtifactKey] = addExecutionCount(skills[fact.ArtifactKey], isCurrent)
				stats.SkillTotal = addExecutionCount(stats.SkillTotal, isCurrent)
				skillDays[day] = addExecutionCount(skillDays[day], isCurrent)
				continue
			}
			if fact.Status != "ready" || fact.ArtifactKey == "" {
				continue
			}
			kind, _, _ := strings.Cut(fact.Modality, ".")
			if kind == "document" {
				kind = "text"
			}
			if !one(kind, "image", "video", "text", "audio") {
				continue
			}
			key := [3]string{periodKey, kind, fact.ArtifactKey}
			if seen[key] {
				continue
			}
			seen[key] = true
			outputs[kind] = addExecutionCount(outputs[kind], isCurrent)
			if isCurrent {
				entry := outputDays[day]
				switch kind {
				case "image":
					entry.Image++
				case "video":
					entry.Video++
				case "text":
					entry.Text++
				case "audio":
					entry.Audio++
				}
				outputDays[day] = entry
			}
		}
	}
	for _, kind := range []string{"image", "video", "text", "audio"} {
		stats.Outputs = append(stats.Outputs, Breakdown{Key: kind, Pair: outputs[kind]})
	}
	for name, pair := range skills {
		stats.SkillCalls = append(stats.SkillCalls, Breakdown{Key: name, Pair: pair})
	}
	sort.Slice(stats.SkillCalls, func(i, j int) bool {
		a, b := stats.SkillCalls[i], stats.SkillCalls[j]
		if a.Current != b.Current {
			return a.Current > b.Current
		}
		return a.Key < b.Key
	})
	for _, day := range outputDays {
		stats.OutputTrend = append(stats.OutputTrend, day)
	}
	sort.Slice(stats.OutputTrend, func(i, j int) bool { return stats.OutputTrend[i].Day < stats.OutputTrend[j].Day })
	for _, day := range stats.OutputTrend {
		stats.SkillTrend = append(stats.SkillTrend, Bucket{Day: day.Day, Pair: skillDays[day.Day]})
	}
	return stats
}

func addExecutionCount(pair Pair, current bool) Pair {
	if current {
		pair.Current++
	} else {
		pair.Previous++
	}
	return pair
}
