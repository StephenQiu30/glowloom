package media_test

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

func TestUploadRealCOSOriginalRenditionsAndPreview(t *testing.T) {
	if os.Getenv("GLOWLOOM_TEST_OBJECT_STORAGE") != "1" || os.Getenv("GLOWLOOM_TEST_MEDIA_STORE_DB_DSN") == "" {
		t.Skip("set isolated GLOWLOOM_TEST_MEDIA_STORE_DB_DSN, GLOWLOOM_TEST_OBJECT_STORAGE=1 and related GLOWLOOM_ENV_FILE")
	}
	database := mediaStoreDB(t)
	actor, project := mediaStoreProject(t, database)
	objects := glbTestObjects(t)
	store := mediaTestStore(database)
	service := mediaFixtureRoutedUpload(t, database, store, nil, mediaflow.FFUploadProber{}, mediaflow.FFUploadNormalizer{}, mediaflow.FFUploadRenderer{})
	for _, tc := range []struct {
		name, kind string
		args       []string
		renditions int
	}{
		{"reference.png", "image", []string{"-f", "lavfi", "-i", "color=size=64x48", "-frames:v", "1"}, 2},
		{"reference.jpg", "image", []string{"-f", "lavfi", "-i", "color=size=64x48", "-frames:v", "1"}, 2},
		{"reference.webp", "image", []string{"-f", "lavfi", "-i", "color=size=64x48", "-frames:v", "1"}, 2},
		{"reference.mp4", "video", []string{"-f", "lavfi", "-i", "color=size=64x48:rate=10", "-t", "0.2", "-c:v", "libx264", "-pix_fmt", "yuv420p"}, 2},
		{"reference.mov", "video", []string{"-f", "lavfi", "-i", "color=size=64x48:rate=10", "-t", "0.2", "-c:v", "libx264", "-pix_fmt", "yuv420p"}, 2},
		{"reference.mp3", "audio", []string{"-f", "lavfi", "-i", "sine=frequency=440:duration=0.2", "-c:a", "libmp3lame"}, 2},
		{"reference.wav", "audio", []string{"-f", "lavfi", "-i", "sine=frequency=440:duration=0.2", "-c:a", "pcm_s16le"}, 2},
		{"reference.m4a", "audio", []string{"-f", "lavfi", "-i", "sine=frequency=440:duration=0.2", "-c:a", "aac"}, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fixture := filepath.Join(t.TempDir(), tc.name)
			args := append([]string{"-nostdin", "-hide_banner", "-loglevel", "error", "-y"}, tc.args...)
			if tc.name == "reference.webp" {
				// A locally encoded 4x4 black WebP avoids requiring an optional
				// FFmpeg WebP encoder while still exercising its real decoder.
				data, err := base64.StdEncoding.DecodeString("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoEAAQAAgA0JaQAA3AA/vv9UAA=")
				if err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(fixture, data, 0600); err != nil {
					t.Fatal(err)
				}
			} else if output, err := exec.CommandContext(t.Context(), "ffmpeg", append(args, fixture)...).CombinedOutput(); err != nil {
				t.Fatalf("create media fixture: %v: %s", err, output)
			}
			reader, err := os.Open(fixture)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = reader.Close() }()
			file, err := mediaapp.ReadUpload(t.Context(), reader, tc.name)
			if err != nil {
				t.Fatalf("read real %s: %v", tc.name, err)
			}
			defer func() { _ = file.Close() }()
			in := uploadInput(t)
			in.Actor = mediaActor(actor)
			in.Request.ProjectID = project
			in.Request.FileName = tc.name
			in.File = file
			result, err := fixtureProjectUpload(t.Context(), service, in)
			if err != nil {
				t.Fatalf("real %s upload failed: %v", tc.name, err)
			}
			asset, err := store.FindAsset(t.Context(), mediaActor(actor), project, result.Asset.ID)
			if err != nil {
				t.Fatal(err)
			}
			rends, err := store.FindRenditions(t.Context(), mediaActor(actor), project, result.Asset.ID)
			if err != nil {
				t.Fatal(err)
			}
			keys := []string{asset.ObjectKey}
			for _, rendition := range rends {
				keys = append(keys, rendition.ObjectKey)
			}
			t.Cleanup(func() {
				ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
				defer cancel()
				for _, key := range keys {
					if err := objects.Remove(ctx, key); err != nil {
						t.Error("exact test object cleanup failed")
					}
				}
			})
			if result.Asset.Kind != tc.kind || !asset.CanReference() || len(rends) != tc.renditions {
				t.Fatalf("upload ready result=%+v renditions=%d", result, len(rends))
			}
			for _, rendition := range rends {
				info, err := objects.Stat(t.Context(), rendition.ObjectKey)
				if err != nil || rendition.ByteSize == nil || *rendition.ByteSize != info.Size || info.SHA256 == "" || (rendition.Kind != domain.RenditionAudioPreview && (rendition.Width == nil || rendition.Height == nil)) {
					t.Fatalf("real %s rendition verification failed", rendition.Kind)
				}
			}
			preview, err := mediaapp.NewRoutedAssetQuery(store, mediaFixtureReadObjects(t), 5*time.Minute).WithPreviewAccess(mediaPreviewAccess(database)).Preview(t.Context(), mediaActor(actor), project, result.Asset.ID)
			if err != nil {
				t.Fatal("authorized preview signing failed", err)
			}
			req, err := http.NewRequestWithContext(t.Context(), "GET", preview.URL, nil)
			if err != nil {
				t.Fatal("preview request invalid")
			}
			response, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal("private original preview retrieval failed")
			}
			defer func() { _ = response.Body.Close() }()
			hash := sha256.New()
			size, err := io.Copy(hash, io.LimitReader(response.Body, file.Size+1))
			if err != nil || response.StatusCode != 200 || size != file.Size || hex.EncodeToString(hash.Sum(nil)) != file.SHA256 {
				t.Fatalf("retrieved %s differs from uploaded bytes: status=%d size=%d", tc.name, response.StatusCode, size)
			}

			// A read-only session must get a real independent rendition for playback.
			viewer := mediaapp.NewRoutedAssetQuery(store, mediaFixtureReadObjects(t), 5*time.Minute).
				WithPreviewAccess(func(context.Context, mediaapp.Actor) (bool, error) { return true, nil })
			limited, err := viewer.Preview(t.Context(), mediaActor(actor), project, result.Asset.ID)
			if err != nil || limited.URL == preview.URL {
				t.Fatalf("restricted %s preview: %v", tc.kind, err)
			}
			wanted := map[string]domain.RenditionKind{"image": domain.RenditionThumb640, "video": domain.RenditionProxy720p, "audio": domain.RenditionAudioPreview}[tc.kind]
			var expected string
			for _, r := range rends {
				if r.Kind == wanted {
					info, err := objects.Stat(t.Context(), r.ObjectKey)
					if err != nil {
						t.Fatal(err)
					}
					expected = info.SHA256
				}
			}
			req, err = http.NewRequestWithContext(t.Context(), http.MethodGet, limited.URL, nil)
			if err != nil {
				t.Fatal(err)
			}
			derived, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = derived.Body.Close() }()
			hash.Reset()
			if _, err = io.Copy(hash, derived.Body); err != nil || derived.StatusCode != 200 || expected == file.SHA256 || hex.EncodeToString(hash.Sum(nil)) != expected {
				t.Fatalf("preview was not the expected distinct %s: %v", wanted, err)
			}
		})
	}
}
