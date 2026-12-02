package agentboundary_test

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	projectexport "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/editproject"
	toolff "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/ffmpeg"
	toolapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
	tool "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/domain"
)

func sceneColorClip(t *testing.T, color string, duration int64) (string, string, int64) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "shot.mp4")
	out, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", fmt.Sprintf("color=c=%s:size=64x64:rate=50", color), "-frames:v", strconv.FormatInt(duration/20, 10), "-c:v", "libx264", "-pix_fmt", "yuv420p", path).CombinedOutput()
	require.NoError(t, err, string(out))
	content, err := os.ReadFile(path)
	require.NoError(t, err)
	return path, fmt.Sprintf("%x", sha256.Sum256(content)), int64(len(content))
}

// Admit both exports from the same persisted cut and render the exact inputs
// from the two durable jobs. All three source videos are generated locally.
func checkSceneExports(t *testing.T, db *gorm.DB, actor identity.Principal, project uuid.UUID, source tool.Source, paths map[uuid.UUID]string) {
	t.Helper()
	store := mediawire.ProvideRoutedMediaExportStore(db, mediawire.NewMediaWorkerScopeAccess)
	engine, err := toolff.NewRenderer(mediaflow.FFProber{})
	require.NoError(t, err)
	renderer := projectexport.NewRenderer(engine)
	for _, kind := range []tool.OutputKind{tool.OutputVideo, tool.OutputFCPXML} {
		job, err := store.Create(t.Context(), actor, project, uuid.New(), toolapp.CreateInput{CanvasID: source.CanvasID, NodeID: source.NodeID, Revision: source.Revision, OutputKind: kind})
		require.NoError(t, err)
		var raw []byte
		require.NoError(t, db.Raw("SELECT frozen FROM mediatool.export_job WHERE id=?", job.ID).Row().Scan(&raw))
		var frozen tool.FrozenExport
		require.NoError(t, json.Unmarshal(raw, &frozen))
		require.Len(t, frozen.Inputs, 3)
		require.Equal(t, source, job.Source)
		for _, clip := range frozen.Timeline.Clips {
			require.NotEmpty(t, clip.AssetSHA256)
		}
		if kind.IsArtifact() {
			require.Equal(t, &source, frozen.Source)
		}
		out, err := renderer.Render(t.Context(), frozen, paths, nil)
		require.NoError(t, err)
		defer func() { _ = out.Close() }()
		if kind == tool.OutputVideo {
			// Sample the frames after the author's trim, including the resulting gap.
			for _, sample := range []struct {
				when    string
				channel int
			}{{"0.4", 0}, {"1.5", 1}, {"1.9", -1}, {"2.5", 2}} {
				rgb, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-ss", sample.when, "-i", out.File.Name(), "-frames:v", "1", "-vf", "crop=2:2:(iw-2)/2:(ih-2)/2,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1").Output()
				require.NoError(t, err)
				require.Len(t, rgb, 3)
				for channel, value := range rgb {
					if channel == sample.channel {
						require.Greater(t, int(value), 90)
					} else {
						require.Less(t, int(value), 30)
					}
				}
			}
			probe, err := (mediaflow.FFProber{}).Probe(t.Context(), out)
			require.NoError(t, err)
			require.NotNil(t, probe.DurationMS)
			require.InDelta(t, 3500, *probe.DurationMS, 45)
			continue
		}
		archive, err := zip.NewReader(out.File, out.Size)
		require.NoError(t, err)
		var names []string
		packaged := 0
		for _, member := range archive.File {
			if strings.HasSuffix(member.Name, ".mp4") {
				packaged++
			}
			if !strings.HasSuffix(member.Name, ".fcpxml") {
				continue
			}
			doc, err := member.Open()
			require.NoError(t, err)
			dec := xml.NewDecoder(doc)
			for {
				token, err := dec.Token()
				if errors.Is(err, io.EOF) {
					break
				}
				require.NoError(t, err)
				start, ok := token.(xml.StartElement)
				if !ok || start.Name.Local != "asset-clip" {
					continue
				}
				for _, attr := range start.Attr {
					if attr.Name.Local == "name" {
						names = append(names, attr.Value)
					}
				}
			}
			require.NoError(t, doc.Close())
		}
		require.Equal(t, 3, packaged)
		require.Equal(t, []string{frozen.Timeline.Clips[0].Title, frozen.Timeline.Clips[1].Title, frozen.Timeline.Clips[2].Title}, names)
	}
}
