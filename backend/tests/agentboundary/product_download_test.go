package agentboundary_test

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	toolapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
	tool "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/domain"
)

func (s *productStudio) verifyFiles(t *testing.T, final app.SceneTimeline, cut graph.TimelineConfig) {
	t.Helper()
	for _, kind := range []tool.OutputKind{tool.OutputVideo, tool.OutputFCPXML} {
		input := toolapp.CreateInput{CanvasID: s.canvas, NodeID: *final.TimelineNodeID, Revision: final.ExportRevision, OutputKind: kind, Settings: &tool.ExportSettings{FileName: "新品", Destination: "local", Resolution: 720}}
		job := recoverEpisodeJob(t, s.episodeStudio, input)
		s.render(t, job.ID)
		path := "/api/media-exports/" + job.ID.String()
		query := "?project_id=" + s.project.String()
		var done tool.ExportJob
		decode(t, s.call(t, "GET", path+query, nil, 200), &done)
		require.Equal(t, job.Source, done.Source)
		require.Equal(t, tool.Succeeded, done.Status, "%+v", done)
		body := s.call(t, "GET", path+"/download"+query, nil, 200)
		require.Equal(t, *done.SHA256, fmt.Sprintf("%x", sha256.Sum256(body)))
		if kind == tool.OutputVideo {
			probeProductVideo(t, body)
			retainFixture(t, ".mp4", body)
		} else {
			probeProductProject(t, body, cut)
			retainFixture(t, ".zip", body)
		}
	}
	require.EqualValues(t, 1, s.attempts.videos.Load())
	require.EqualValues(t, 1, s.attempts.packages.Load())
}

func probeProductVideo(t *testing.T, body []byte) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "product.mp4")
	require.NoError(t, os.WriteFile(path, body, 0600))
	frames, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-xerror", "-i", path, "-map", "0:v:0", "-vf", "crop=32:32,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-").Output()
	require.NoError(t, err)
	checkCutFrames(t, frames, cutColor{14, 255, 0, 0}, cutColor{12, 255, 255, 0}, cutColor{3, 0, 0, 0}, cutColor{14, 0, 0, 255})
	audio, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-xerror", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "s16le", "-").Output()
	require.NoError(t, err)
	require.InDelta(t, 1.8, float64(len(audio))/2/48000, 0.05)
	require.Greater(t, len(bytes.Trim(audio, "\x00")), 150000)
}
func probeProductProject(t *testing.T, body []byte, cut graph.TimelineConfig) {
	t.Helper()
	archive, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	require.NoError(t, err)
	var doc struct {
		Clips []struct {
			Name  string `xml:"name,attr"`
			Start string `xml:"start,attr"`
		} `xml:"library>event>project>sequence>spine>gap>asset-clip"`
	}
	var manifest struct{ Timeline graph.TimelineConfig }
	files := map[string]string{}
	for _, f := range archive.File {
		file, err := f.Open()
		require.NoError(t, err)
		raw, err := io.ReadAll(io.LimitReader(file, 1<<20))
		require.NoError(t, err)
		require.NoError(t, file.Close())
		switch {
		case f.Name == "manifest.json":
			require.NoError(t, json.Unmarshal(raw, &manifest))
		case strings.HasSuffix(f.Name, "Info.fcpxml"):
			require.NoError(t, xml.Unmarshal(raw, &doc))
			verifyProjectDTD(t, raw)
		case strings.HasSuffix(f.Name, ".mp4"), strings.HasSuffix(f.Name, ".wav"):
			files[filepath.Base(f.Name)] = fmt.Sprintf("%x", sha256.Sum256(raw))
		}
	}
	require.Equal(t, cut, manifest.Timeline)
	require.Len(t, files, 4)
	require.Len(t, doc.Clips, 4)
	for i, c := range cut.Clips {
		ext := ".mp4"
		if c.Kind == "audio" {
			ext = ".wav"
		}
		require.Equal(t, c.AssetSHA256, files[c.AssetID.String()+ext])
		found := false
		for _, item := range doc.Clips {
			if item.Name != c.Title {
				continue
			}
			found = true
			if i == 1 {
				// The new source runs at 24 fps. Its 100 ms trim lands on frame 2.
				require.Equal(t, "1/12s", item.Start)
			}
		}
		require.True(t, found, "clip %s", c.Title)
	}
}
