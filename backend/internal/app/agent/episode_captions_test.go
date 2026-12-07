package agent

import (
	"testing"

	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
)

func TestEpisodeCaption(t *testing.T) {
	track := uuid.New()
	shot := app.SceneTimelineShot{NodeID: uuid.New(), Prompt: "景别：近景\n对白：小林：今晚还有船吗？\n动作：抬头", DurationMS: 5042}
	clip, ok := episodeCaption(shot, track, 3500)
	if !ok || clip.Text != "小林：今晚还有船吗？" || clip.StartMS != 3500 || clip.DurationMS != 5042 || clip.TrackID != track {
		t.Fatal(clip)
	}
	shot.Prompt = "对白：无\n对白: 待补充"
	if _, ok := episodeCaption(shot, track, 0); ok {
		t.Fatal("placeholder caption")
	}
}
