package script_test

import (
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

func TestDocumentLayoutRecognition(t *testing.T) {
	for _, s := range []string{"前言😀\n## 第１集 雨\n内景 茶室 日\n林：好。\n## 第2集\n场景 2\n字幕：次日", "Notes\n**Episode 1**\n### INT. LAB - DAY\n**KAI (V.O.)**\n\nNo.\n**EP 2**\nI/E. BUS - DAY\nSUPER: Later", "Notes\n# Chapter 1\nEXT. SEA - DAY\nLEE\nMorning!\n# Chapter 2\nINT/EXT. CAR\nCUT TO:"} {
		r, err := domain.RulesSplit(s)
		if err != nil || len(r.Episodes) != 2 || r.Preface == nil {
			t.Fatalf("unexpected boundaries: %+v %v", r, err)
		}
		for i, v := range r.Episodes {
			ls, e := domain.EpisodeLines(domain.Episode{Start: v.Start, End: v.End}, s)
			if e != nil || len(ls) < 3 || ls[1].Suggested != "heading" || i == 1 && ls[2].Suggested != "action" || i == 0 && ls[2].Suggested != "dialogue" && ls[2].Suggested != "voiceover" {
				t.Fatalf("%d %+v %v", i, ls, e)
			}
			for _, l := range ls {
				raw, e := domain.ScalarSlice(s, l.Start, l.End)
				if e != nil || raw != l.Text {
					t.Fatal("source drift")
				}
			}
		}
	}
}
func TestUnstructuredStoryKeepsUncertainBoundaries(t *testing.T) {
	r, err := domain.RulesSplit("Notes about EP 2\nA person walks.\n\nThen leaves.")
	if err != nil || len(r.Episodes) != 1 || len(r.Warnings) != 1 {
		t.Fatal(r, err)
	}
}
