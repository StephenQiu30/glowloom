package agent

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	setting "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

func TestLookQuoteUsesWardrobeInsteadOfReplayingTheAction(t *testing.T) {
	episode, look := uuid.New(), uuid.New()
	const quote = "Robin puts on a red jacket"
	cues := scopedLooks([]script.LookCue{{Name: "red jacket", Quote: quote, EpisodeID: episode}})
	if len(cues) != 1 || !strings.Contains(cues[0].Description, quote) || strings.Contains(cues[0].Description, "待核对") {
		t.Fatalf("expected a durable look cue, got %+v", cues)
	}
	c := setting.CharacterContent{Name: "Robin", Description: "Robin jumps across the river with Taylor.", Looks: []setting.LookContent{{
		ID: look, Name: cues[0].Name, Description: cues[0].Description, AppliesTo: cues[0].AppliesTo,
	}}}
	c.Definition.Appearance = "short hair"
	for _, suffix := range []string{"", "待核对参考图。"} {
		c.Looks[0].Description = cues[0].Description + suffix
		prompt, title, err := turnaroundText(&c, &look)
		if err != nil || title != "Robin · red jacket" || !strings.Contains(prompt, quote) || !strings.Contains(prompt, "short hair") || strings.Contains(prompt, "Taylor") || strings.Contains(prompt, "待核对") {
			t.Fatalf("look quote %q, %q: %v", prompt, title, err)
		}
	}
	c.Looks[0].Description = "manual reference"
	prompt, _, err := turnaroundText(&c, &look)
	if err != nil || !strings.Contains(prompt, c.Description) || !strings.Contains(prompt, c.Looks[0].Description) {
		t.Fatalf("manual description was altered: %q", prompt)
	}
	unrelated := uuid.New()
	if _, _, err := turnaroundText(&c, &unrelated); err == nil {
		t.Fatal("unknown look must fail")
	}
}
