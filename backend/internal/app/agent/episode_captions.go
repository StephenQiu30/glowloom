package agent

import (
	"strings"

	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

// Only the explicit dialogue field is eligible. Never caption shot directions.
func episodeCaption(shot app.SceneTimelineShot, track uuid.UUID, start int64) (graph.TimelineClip, bool) {
	var lines []string
	for _, line := range strings.Split(shot.Prompt, "\n") {
		field, body, ok := strings.Cut(strings.Replace(strings.TrimSpace(line), "：", ":", 1), ":")
		if !ok || strings.TrimSpace(field) != "对白" {
			continue
		}
		body = strings.TrimSpace(body)
		switch body {
		case "", "无", "无对白", "待补充", "无。", "无对白。", "—":
			continue
		}
		lines = append(lines, body)
	}
	if len(lines) == 0 {
		return graph.TimelineClip{}, false
	}
	return graph.TimelineClip{ID: uuid.NewSHA1(track, shot.NodeID[:]), TrackID: track, Kind: "subtitle", Title: "对白字幕", Text: strings.Join(lines, "\n"), StartMS: start, DurationMS: shot.DurationMS}, true
}
