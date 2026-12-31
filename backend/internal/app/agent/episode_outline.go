package agent

import (
	"regexp"
	"strings"

	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

var sceneHeading = regexp.MustCompile(`(?i)^(?:内景|外景|第\s*[0-9一二三四五六七八九十百零〇两]+\s*场|场景\s*[0-9一二三四五六七八九十百]+|scene\s+[0-9]+|(?:INT\.?/EXT|INT|EXT|I/E)\.)(?:[\s:：.、—-]|$)`)

var markdownScenePrefix = regexp.MustCompile(`^#{1,6}\s+`)

// Normalize only the heading label. Pins must still index the unmodified source.
func sceneLabel(raw string) string {
	line := markdownScenePrefix.ReplaceAllString(strings.TrimSpace(raw), "")
	for _, mark := range []string{"**", "__", "*", "_"} {
		if len(line) > 2*len(mark) && strings.HasPrefix(line, mark) && strings.HasSuffix(line, mark) {
			return strings.TrimSpace(line[len(mark) : len(line)-len(mark)])
		}
	}
	return line
}

// Coordinates in the episode and confirmed structure index canonical Unicode scalars.
// The single-scene Agent takes source-local coordinates; composition separators
// and other episodes must never leak into its prompt.
func episodeOutline(version uuid.UUID, body []rune, start, end int, spans []script.SourceSpan, formal []script.StructureScene) ([]app.EpisodeScene, error) {
	if start < 0 || end > len(body) || start >= end {
		return nil, domain.ErrInvalid
	}
	var scenes []app.EpisodeScene
	appendScene := func(title string, from, to int, source script.SourceSpan) error {
		if from >= to || strings.TrimSpace(string(body[from:to])) == "" || script.IsEpisodeHeading(string(body[from:to])) {
			return nil
		}
		if to-from > 8000 {
			return domain.ErrInvalid
		}
		pin := app.EpisodeSource{VersionID: version, LineageID: source.LineageID, SourceID: source.SourceID, Start: from - source.Start, End: to - source.Start}
		if to > source.End {
			pin.Start, pin.End, pin.VersionSpan = from, to, true
		}
		if r := []rune(title); len(r) > 128 {
			title = string(r[:128])
		}
		scenes = append(scenes, app.EpisodeScene{Title: title, Source: pin})
		return nil
	}
	if len(formal) > 0 {
		for _, scene := range formal {
			found := false
			for _, span := range spans {
				if scene.Start >= start && scene.End <= end && scene.Start >= span.Start && scene.Start < span.End {
					if err := appendScene(scene.Heading, scene.Start, scene.End, span); err != nil {
						return nil, err
					}
					found = true
					break
				}
			}
			if !found {
				return nil, domain.ErrConflict
			}
		}
	} else {
		for _, span := range spans {
			from, to := max(start, span.Start), min(end, span.End)
			if from >= to {
				continue
			}
			mark := from
			title := ""
			seenHeading := false
			for pos := from; pos < to; {
				lineEnd := pos
				for lineEnd < to && body[lineEnd] != '\n' {
					lineEnd++
				}
				line := strings.TrimSpace(string(body[pos:lineEnd]))
				if label := sceneLabel(line); sceneHeading.MatchString(label) {
					if seenHeading {
						if err := appendScene(title, mark, pos, span); err != nil {
							return nil, err
						}
						mark = pos
					}
					title = label
					seenHeading = true
				} else if title == "" && line != "" {
					title = line
				}
				pos = lineEnd + 1
			}
			if err := appendScene(title, mark, to, span); err != nil {
				return nil, err
			}
		}
	}
	if len(scenes) == 0 {
		return nil, domain.ErrInvalid
	}
	return scenes, nil
}
