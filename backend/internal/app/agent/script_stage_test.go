package agent

import (
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	"github.com/google/uuid"
)

func TestScriptStageOnlyHoldsImmutableAssetCandidates(t *testing.T) {
	run, canvas, episode, project, split := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	input := stageAssetsInput{OperationID: uuid.New(), SourceRunID: run, EpisodeID: episode,
		Source: scriptExcerptPin{Start: 2, End: 27, VersionID: uuid.New(), LineageID: uuid.New(), SourceID: uuid.New()},
		Cards:  []draftCard{{Kind: "character", Title: "Mira", Text: "Mira reads"}, {Kind: "prop", Title: "Compass", Text: "Mira holds a compass"}}}
	scope := domain.Scope{ProjectID: project, CanvasID: &canvas}
	episodes := []script.Episode{{ID: episode, VersionID: input.Source.VersionID, ProjectID: project, SplitSetID: split, Start: 2, End: 27}}
	rec, err := stageDelivery(run, scope, input, split, episodes)
	if err != nil || rec.Status != "staged" || rec.Revision != 0 || rec.CommitSeq != 0 || len(rec.Nodes) != 0 || len(rec.Candidates) != 2 {
		t.Fatalf("invalid stage: %+v %v", rec, err)
	}
	candidate, err := stagedCandidate(rec, run, 1)
	if err != nil || candidate.Name != "Compass" || candidate.Description != "Mira holds a compass" || candidate.Source.NodeID != rec.Candidates[1].ID || candidate.Source.Digest == "" {
		t.Fatal("missing source identity", err)
	}
	again, err := stageDelivery(run, scope, input, split, episodes)
	if err != nil || again.Candidates[1].ID != candidate.Source.NodeID || again.Candidates[0].ID == candidate.Source.NodeID {
		t.Fatal("unstable delivery")
	}
	if _, err = stagedCandidate(rec, uuid.New(), 1); err == nil {
		t.Fatal("foreign run")
	}
	rec.Candidates[1].Position = 0
	if _, err = stagedCandidate(rec, run, 1); err == nil {
		t.Fatal("reordered candidate")
	}
	rec.Candidates[1].Position = 1
	rec.Candidates[1].ID = uuid.New()
	if _, err = stagedCandidate(rec, run, 1); err == nil {
		t.Fatal("changed candidate")
	}
	for _, mutate := range []func(*stageAssetsInput){
		func(in *stageAssetsInput) { in.SourceRunID = uuid.New() },
		func(in *stageAssetsInput) { in.OperationID = uuid.Nil },
		func(in *stageAssetsInput) { in.EpisodeID = uuid.New() },
		func(in *stageAssetsInput) { in.Source.Start++ },
		func(in *stageAssetsInput) { in.Source.EpisodeID = &episode },
		func(in *stageAssetsInput) { in.Cards = nil },
		func(in *stageAssetsInput) { in.Cards[0].Kind = "shot" },
		func(in *stageAssetsInput) { in.Cards[0].Title = " " },
		func(in *stageAssetsInput) { in.Cards[0].Text = " " },
	} {
		bad := input
		bad.Cards = append([]draftCard(nil), input.Cards...)
		mutate(&bad)
		if _, e := stageDelivery(run, scope, bad, split, episodes); e == nil {
			t.Fatalf("accepted invalid stage %+v", bad)
		}
	}
	if _, e := stageDelivery(run, scope, input, uuid.New(), episodes); e == nil {
		t.Fatal("wrong split")
	}
	duplicate := episodes[0]
	duplicate.ID = uuid.New()
	if _, e := stageDelivery(run, scope, input, split, append(episodes, duplicate)); e == nil {
		t.Fatal("ambiguous span")
	}
	duplicate.Start++
	duplicate.ProjectID = uuid.New()
	if _, e := stageDelivery(run, scope, input, split, append(episodes, duplicate)); e == nil {
		t.Fatal("mixed project")
	}
	scope.CanvasID = nil
	if _, e := stageDelivery(run, scope, input, split, episodes); e == nil {
		t.Fatal("missing scope")
	}
}
