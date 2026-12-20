package agentboundary_test

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	toolapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
	tool "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/domain"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

type exportAttempts struct {
	videos, packages atomic.Int32
	failFirstPackage atomic.Bool
}

type episodeRenderer struct {
	toolapp.ArtifactRenderer
	attempts *exportAttempts
}

func (r episodeRenderer) Render(ctx context.Context, frozen tool.FrozenExport, paths map[uuid.UUID]string, progress func(int, tool.ExportStage) error) (*media.Downloaded, error) {
	if frozen.OutputKind == tool.OutputVideo {
		r.attempts.videos.Add(1)
	}
	if frozen.OutputKind == tool.OutputFCPXML {
		r.attempts.packages.Add(1)
		if r.attempts.failFirstPackage.Swap(false) {
			return nil, toolapp.ErrInvalidExport
		}
	}
	return r.ArtifactRenderer.Render(ctx, frozen, paths, progress)
}

// Submit the HTTP command but discard its response body. Recording only the
// key ensures a fresh API instance cannot rely on in-memory task identity.
func lostAdmission(t *testing.T, instance *httptest.Server, path string, input any, key string) {
	t.Helper()
	raw, err := json.Marshal(input)
	require.NoError(t, err)
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, instance.URL+path, bytes.NewReader(raw))
	require.NoError(t, err)
	req.Header.Set("Idempotency-Key", key)
	req.Header.Set("Content-Type", "application/json")
	res, err := instance.Client().Do(req)
	require.NoError(t, err)
	require.NoError(t, res.Body.Close())
	require.Equal(t, http.StatusAccepted, res.StatusCode)
	instance.Close()
}

func recoverEpisodeJob(t *testing.T, s episodeStudio, source toolapp.CreateInput) tool.ExportJob {
	t.Helper()
	path := "/api/projects/" + s.project.String() + "/media-exports"
	key := uuid.NewString()
	lostAdmission(t, s.newExports(t), path, source, key)
	reopened := s.newExports(t)
	defer reopened.Close()
	api := reopened.URL + path
	var page toolapp.ExportPage
	decode(t, requestJSON(t, reopened.Client(), "GET", api+"?canvas_id="+s.canvas.String()+"&node_id="+source.NodeID.String(), nil, nil, 200), &page)
	var found []tool.ExportJob
	for _, item := range page.Items {
		if item.OutputKind == source.OutputKind && item.Source.Revision == source.Revision {
			found = append(found, item)
		}
	}
	require.Len(t, found, 1)
	var job tool.ExportJob
	headers := map[string]string{"Idempotency-Key": key}
	decode(t, requestJSON(t, reopened.Client(), "POST", api, source, headers, 202), &job)
	require.Equal(t, found[0].ID, job.ID)
	require.Equal(t, 1, job.Attempt)
	changed := source
	changed.Revision++
	requestJSON(t, reopened.Client(), "POST", api, changed, headers, 409)
	return job
}

// Change the current edit after packaging failed. Reusing the original task
// must fetch its frozen input, even though the live canvas now has a newer cut.
func retryEpisodePackage(t *testing.T, s episodeStudio, job tool.ExportJob) {
	t.Helper()
	require.Equal(t, tool.Failed, job.Status)
	require.Equal(t, 1, job.Attempt)
	node := episodeNode(t, s.state(t), job.Source.NodeID)
	next := *node.Config.Timeline
	next.Clips[0].SourceStartMS += 100
	next.Clips[0].DurationMS -= 100
	edit := editorField(t, episodeNode(t, s.state(t), node.ID), "timeline", map[string]any{"timeline": next})
	doc, err := canvasfixture.NewEditService(s.cutStore()).Edit(t.Context(), s.actor, s.canvas, uuid.NewString(), canvasfixture.EditInput{Operations: []graph.Operation{edit}})
	require.NoError(t, err)
	require.Greater(t, doc.Revision, job.Source.Revision)
	key := uuid.NewString()
	body := toolapp.ControlInput{ProjectID: s.project, Revision: job.Revision}
	path := "/api/media-exports/" + job.ID.String() + "/retry"
	lostAdmission(t, s.newExports(t), path, body, key)
	reopened := s.newExports(t)
	defer reopened.Close()
	var retry tool.ExportJob
	decode(t, requestJSON(t, reopened.Client(), "POST", reopened.URL+path, body, map[string]string{"Idempotency-Key": key}, 202), &retry)
	require.Equal(t, job.ID, retry.ID)
	require.Equal(t, job.Source, retry.Source)
	require.Equal(t, 2, retry.Attempt)
	requestJSON(t, reopened.Client(), "POST", reopened.URL+path, body, map[string]string{"Idempotency-Key": uuid.NewString()}, 409)
	s.render(t, job.ID)
	require.EqualValues(t, 2, s.attempts.packages.Load())
	require.EqualValues(t, 1, s.attempts.videos.Load())
}

func episodeDownloads(t *testing.T, s episodeStudio, preview app.SceneTimeline, basic bool) {
	t.Helper()
	var video tool.ExportJob
	client := s.public.Client()
	s.attempts.failFirstPackage.Store(true)
	for _, kind := range []tool.OutputKind{tool.OutputVideo, tool.OutputFCPXML} {
		input := toolapp.CreateInput{CanvasID: s.canvas, NodeID: *preview.TimelineNodeID, Revision: preview.ExportRevision, OutputKind: kind, Settings: &tool.ExportSettings{FileName: "回程", Destination: "local", Resolution: 720}}
		job := recoverEpisodeJob(t, s, input)
		s.render(t, job.ID)
		root := s.public.URL + "/api/media-exports/" + job.ID.String()
		query := "?project_id=" + s.project.String()
		read := func() tool.ExportJob {
			var current tool.ExportJob
			decode(t, requestJSON(t, client, "GET", root+query, nil, nil, 200), &current)
			require.Equal(t, job.Source, current.Source)
			require.Equal(t, job.ID, current.ID)
			return current
		}
		job = read()
		if kind == tool.OutputFCPXML {
			require.Equal(t, video.Source, job.Source)
			videoURL := s.public.URL + "/api/media-exports/" + video.ID.String()
			checkVideo := func() {
				original := requestJSON(t, client, "GET", videoURL+"/download"+query, nil, nil, 200)
				require.Equal(t, *video.SHA256, fmt.Sprintf("%x", sha256.Sum256(original)))
				var latest tool.ExportJob
				decode(t, requestJSON(t, client, "GET", videoURL+query, nil, nil, 200), &latest)
				require.Equal(t, video, latest)
			}
			checkVideo()
			retryEpisodePackage(t, s, job)
			checkVideo()
			job = read()
			require.Equal(t, 2, job.Attempt)
		}
		require.Equal(t, tool.Succeeded, job.Status)
		body := requestJSON(t, client, "GET", root+"/download"+query, nil, nil, 200)
		require.Equal(t, *job.SHA256, fmt.Sprintf("%x", sha256.Sum256(body)))
		if kind == tool.OutputVideo {
			video = job
			probeEpisodeVideo(t, body, basic)
			if !basic {
				srt := requestJSON(t, client, "GET", root+"/subtitles"+query, nil, nil, 200)
				require.Contains(t, string(srt), "00:00:00,600 --> 00:00:01,200")
				require.Contains(t, string(srt), "阿禾：还来得及。")
				retainFixture(t, ".srt", srt)
				retainFixture(t, ".mp4", body)
			}
			continue
		}
		verifyEpisodeArchive(t, body, job.Source, preview, basic)
		if !basic {
			retainFixture(t, ".zip", body)
		}
	}
	var count int64
	require.NoError(t, s.admin.Raw("SELECT count(*) FROM mediatool.export_job WHERE project_id=? AND node_id=?", s.project, *preview.TimelineNodeID).Scan(&count).Error)
	require.EqualValues(t, 2, count)
	require.EqualValues(t, 1, s.attempts.videos.Load())
}

// Decode every frame. The fixture is a silent 6 x 600 ms sequence at 24 fps.
func probeEpisodeVideo(t *testing.T, body []byte, basic bool) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "episode.mp4")
	require.NoError(t, os.WriteFile(path, body, 0600))
	probe, err := exec.CommandContext(t.Context(), "ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height,r_frame_rate,duration,color_space,color_range", "-of", "json", path).Output()
	require.NoError(t, err)
	var streams struct {
		Streams []struct {
			Kind          string `json:"codec_type"`
			Width, Height int
			Rate          string  `json:"r_frame_rate"`
			Space         string  `json:"color_space"`
			Range         string  `json:"color_range"`
			Duration      float64 `json:"duration,string"`
		}
	}
	require.NoError(t, json.Unmarshal(probe, &streams))
	require.NotEmpty(t, streams.Streams)
	stream := streams.Streams[0]
	require.Equal(t, "video", stream.Kind)
	require.Equal(t, 1280, stream.Width)
	require.Equal(t, 720, stream.Height)
	require.Equal(t, "24/1", stream.Rate)
	require.Equal(t, "bt709", stream.Space)
	require.Equal(t, "tv", stream.Range)
	require.InDelta(t, 3.6, stream.Duration, 0.05)
	pixels, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-xerror", "-i", path, "-map", "0:v:0", "-vf", "crop=32:32,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-").Output()
	require.NoError(t, err)
	// The first clip was shortened by 100ms only in the edited timeline.
	first := 12
	if basic {
		first = 14
	}
	checkCutFrames(t, pixels, cutColor{first, 255, 0, 0}, cutColor{14 - first, 0, 0, 0},
		cutColor{15, 0, 128, 0}, cutColor{14, 0, 0, 255}, cutColor{15, 255, 255, 0},
		cutColor{14, 128, 0, 128}, cutColor{14, 0, 255, 255})
}

type cutColor struct{ frames, r, g, b int }

// Check every frame, including the transitions and any intentional gaps.
func checkCutFrames(t *testing.T, rgb []byte, runs ...cutColor) {
	t.Helper()
	count := 0
	for _, r := range runs {
		count += r.frames
	}
	require.Len(t, rgb, count*3)
	frame := 0
	for _, r := range runs {
		for range r.frames {
			for c, want := range [3]int{r.r, r.g, r.b} {
				require.InDelta(t, want, rgb[frame*3+c], 12, "frame %d, channel %d", frame, c)
			}
			frame++
		}
	}
}

func verifyEpisodeArchive(t *testing.T, body []byte, source tool.Source, preview app.SceneTimeline, basic bool) {
	t.Helper()
	z, e := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	require.NoError(t, e)
	var manifest struct {
		Source   tool.Source
		Timeline graph.TimelineConfig
	}
	var doc struct {
		Captions []string `xml:"library>event>project>sequence>spine>gap>caption>text>text-style"`
		Clips    []struct {
			Name  string `xml:"name,attr"`
			Start string `xml:"start,attr"`
		} `xml:"library>event>project>sequence>spine>gap>asset-clip"`
	}
	media := map[string]string{}
	for _, f := range z.File {
		file, err := f.Open()
		require.NoError(t, err)
		raw, err := io.ReadAll(io.LimitReader(file, 1<<20))
		require.NoError(t, err)
		require.NoError(t, file.Close())
		switch {
		case strings.HasSuffix(f.Name, ".mp4"):
			media[filepath.Base(f.Name)] = fmt.Sprintf("%x", sha256.Sum256(raw))
		case f.Name == "manifest.json":
			require.NoError(t, json.Unmarshal(raw, &manifest))
		case strings.HasSuffix(f.Name, "Info.fcpxml"):
			verifyProjectDTD(t, raw)
			require.NoError(t, xml.Unmarshal(raw, &doc))
		}
	}
	require.Equal(t, source, manifest.Source)
	require.Len(t, media, 6)
	require.Len(t, doc.Clips, 6)
	for i, shot := range preview.Shots {
		require.Equal(t, shot.SHA256, media[shot.AssetID.String()+".mp4"])
		require.Equal(t, shot.Title, doc.Clips[i].Name)
	}
	if basic {
		require.Equal(t, "0s", doc.Clips[0].Start)
	} else {
		require.Equal(t, "1/10s", doc.Clips[0].Start)
		require.Equal(t, []string{"阿禾：还来得及。"}, doc.Captions)
		require.Equal(t, "保留手工环境声轨", manifest.Timeline.Tracks[len(manifest.Timeline.Tracks)-1].Label)
	}
}

// Check all four edits against the same optional local Apple grammar.
func verifyProjectDTD(t *testing.T, raw []byte) {
	t.Helper()
	if dtd := os.Getenv("GLOWLOOM_TEST_FCPXML_DTD"); dtd != "" {
		cmd := exec.CommandContext(t.Context(), "xmllint", "--nonet", "--noout", "--dtdvalid", dtd, "-")
		cmd.Stdin = bytes.NewReader(raw)
		out, err := cmd.CombinedOutput()
		require.NoError(t, err, "%s", out)
	}
}

// retainFixture writes only the synthetic, public-download fixture bytes.
// verify-local.sh moves them out of its private temporary directory only on success.
func retainFixture(t *testing.T, extension string, body []byte) {
	t.Helper()
	dir := os.Getenv("GLOWLOOM_TEST_AGENT_FIXTURES")
	if dir == "" {
		return
	}
	name := map[string]string{
		"TestStudioEpisodeExport":                           "episode",
		"TestOneWorkAcrossChaptersAndSampleRevision":        "sample",
		"TestProductPackagingChangePreservesEditAndExports": "product",
		"TestTenShotProductionAndFourEdits":                 "sequence",
	}[t.Name()]
	require.NotEmpty(t, name)
	require.Contains(t, []string{".mp4", ".zip", ".srt"}, extension)
	f, err := os.OpenFile(filepath.Join(dir, name+extension), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	require.NoError(t, err)
	_, writeErr := f.Write(body)
	require.NoError(t, f.Close())
	require.NoError(t, writeErr)
}
