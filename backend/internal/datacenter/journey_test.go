package datacenter

import (
	"testing"
	"time"
)

func TestOrderedJourneyAndD7NaturalDays(t *testing.T) {
	base := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	p := period{start: base, end: base.AddDate(0, 0, 7), loc: time.UTC}
	f := Criteria{Unit: "actor", Window: 3, Metric: "loss-2"}
	rows := []Fact{
		{Kind: "registration", ActorID: "a", At: base}, {Kind: "registration", ActorID: "b", At: base},
		{Kind: "manual", ActorID: "a", At: base.Add(time.Hour)}, {Kind: "manual", ActorID: "b", At: base.Add(time.Hour)},
		{Kind: "manual_result", ActorID: "a", At: base.Add(2 * time.Hour)}, {Kind: "adoption", ActorID: "a", At: base.Add(3 * time.Hour)},
		{Kind: "adoption", ActorID: "a", At: base.Add(4 * time.Hour)}, {Kind: "delivery", ActorID: "a", At: base.Add(5 * time.Hour)},
		{Kind: "request", ActorID: "c", At: base.AddDate(0, 0, 6)}, {Kind: "manual", ActorID: "a", At: base.AddDate(0, 0, 7)},
	}
	first := map[string]time.Time{"a": rows[2].At, "b": rows[3].At, "c": rows[8].At}
	steps, cohorts, lost := journey(rows, first, f, p, base.AddDate(0, 0, 9))
	if len(lost) != 1 || lost[0].ActorID != "b" || steps[2].Lost != 1 || steps[4].Completed != 1 || steps[4].Manual != 1 {
		t.Fatal(steps, lost)
	}
	var mature, returned, immature int
	for _, c := range cohorts {
		mature += c.Mature
		returned += c.Returned
		immature += c.Immature
	}
	if mature != 2 || returned != 1 || immature != 1 {
		t.Fatal(cohorts)
	}
	f.Metric = "d7-returned"
	_, _, selected := journey(rows, first, f, p, base.AddDate(0, 0, 9))
	if len(selected) != 1 || selected[0].ActorID != "a" {
		t.Fatal(selected)
	}
}

func TestAdoptionCountsOneStableOutputAndMatureWindow(t *testing.T) {
	start := time.Date(2026, 5, 1, 0, 0, 0, 0, time.UTC)
	p := period{start: start, end: start.AddDate(0, 0, 7), previous: start.AddDate(0, 0, -7), priorEnd: start, loc: time.UTC}
	f := Criteria{Metric: "adoption-used", Period: "current", Window: 2}
	rows := []Fact{{Kind: "output", Key: "1", ArtifactKey: "asset", At: start}, {Kind: "ai_output", Key: "2", ArtifactKey: "asset", At: start}, {Kind: "reuse", Key: "3", ArtifactKey: "asset", At: start.Add(time.Hour)}, {Kind: "work", Key: "4", ArtifactKey: "asset", At: start.Add(time.Hour)}, {Kind: "output", Key: "5", ArtifactKey: "new", At: start.AddDate(0, 0, 4)}}
	n, previous, receipts := adoptionAnalysis(rows, f, p, start.AddDate(0, 0, 5))
	if n.Eligible != 1 || n.Adopted != 1 || n.Observing != 1 || previous.Eligible != 0 || len(receipts) != 1 || receipts[0].Key != "1" {
		t.Fatal(n, previous, receipts)
	}
}
