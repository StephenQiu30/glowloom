package media_test

import (
	"bytes"
	"context"
	"image"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

func clipWithLevels(t *testing.T, audio string, seconds string) *application.Downloaded {
	t.Helper()
	path := filepath.Join(t.TempDir(), "review.mp4")
	args := []string{"-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=blue:size=64x64:r=10,drawbox=x=16:y=16:w=32:h=32:color=red:t=fill:enable='between(n,10,19)'"}
	if audio != "" {
		args = append(args, "-f", "lavfi", "-i", audio, "-c:a", "aac")
	}
	args = append(args, "-t", seconds, "-pix_fmt", "yuv420p", "-y", path)
	if out, err := exec.CommandContext(t.Context(), "ffmpeg", args...).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = f.Close() })
	info, err := f.Stat()
	if err != nil {
		t.Fatal(err)
	}
	return &application.Downloaded{File: f, Size: info.Size(), MIMEType: "video/mp4"}
}

func TestReviewReferenceStaysWithinSelectedSegment(t *testing.T) {
	source := clipWithLevels(t, "", "3")
	frames, err := mediaflow.InspectReferenceSegment(t.Context(), source, 1000, 2000)
	if err != nil || len(frames) != 3 {
		t.Fatal(err, len(frames))
	}
	for i, want := range []int64{1100, 1500, 1900} {
		frame := frames[i]
		im, _, err := image.Decode(bytes.NewReader(frame.Data))
		if err != nil {
			t.Fatal(err)
		}
		r, _, b, _ := im.At(im.Bounds().Dx()/2, im.Bounds().Dy()/2).RGBA()
		if frame.TimestampMS != want || r <= b {
			t.Fatalf("expected the red center at %d, got %d", want, frame.TimestampMS)
		}
	}
	// At 10 fps the next frame after 1910 ms starts exactly at the
	// excluded endpoint. A seek must never include the following shot.
	for _, pair := range [][2]int64{{1910, 2000}, {0, 2}, {-2, 550}, {1000, 3001}, {500, 490}} {
		if frames, err := mediaflow.InspectReferenceSegment(t.Context(), source, pair[0], pair[1]); err == nil || len(frames) != 0 {
			t.Fatalf("invalid samples at %v", pair)
		}
	}
}

func TestReviewReferenceVerifiesTimedEvidenceAndAdjacentFrames(t *testing.T) {
	src := clipWithLevels(t, "anoisesrc=seed=7:amplitude=0.1:sample_rate=48000,volume=0:enable='between(t,1,2)'", "3")
	frames, err := mediaflow.InspectReferenceAt(t.Context(), src, []int64{600, 1350, 2450})
	if err != nil || len(frames) != 3 {
		t.Fatal(err, len(frames))
	}
	for i, f := range frames {
		im, _, err := image.Decode(bytes.NewReader(f.Data))
		if err != nil {
			t.Fatal(err)
		}
		r, _, b, _ := im.At(im.Bounds().Dx()/2, im.Bounds().Dy()/2).RGBA()
		if (i == 1 && r <= b) || (i != 1 && b <= r) {
			t.Fatalf("wrong source at %d ms: red=%d blue=%d", f.TimestampMS, r, b)
		}
	}
	for _, times := range [][]int64{{0}, {2, 1, 3}, {0, 0, 1}, {1, 2, 3000}, {-10, 0, 1}, {0, 100, 200, 300}} {
		if _, err := mediaflow.InspectReferenceAt(t.Context(), src, times); err == nil {
			t.Fatal("invalid or extra targets", times)
		}
	}
	levels, err := mediaflow.InspectReferenceAudio(t.Context(), src)
	if err != nil || levels.Status != "measured" || levels.MeasuredMS != 3000 || len(levels.Quiet) != 1 {
		t.Fatal(err, levels)
	}
	quiet := levels.Quiet[0]
	if quiet.StartMS < 950 || quiet.StartMS > 1100 || quiet.EndMS < 1900 || quiet.EndMS > 2050 {
		t.Fatalf("mislocalized quiet interval: %+v", levels)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := mediaflow.InspectReferenceAudio(ctx, src); err == nil {
		t.Fatal("cancelled")
	}
}

func TestReviewReferenceNeverInventsUnmeasuredAudio(t *testing.T) {
	for _, tc := range []struct {
		name, audio, duration, status string
		length, quiet                 int
	}{
		{"no stream", "", "1", "absent", 0, 0},
		{"silent", "anullsrc=r=48000:cl=stereo", "1", "measured", 1000, 1},
		{"short stream", "anullsrc=r=48000:cl=mono:d=0.1", "1", "measured", 100, 0},
		{"stereo", "anoisesrc=seed=5:amplitude=0.1:sample_rate=48000,pan=stereo|c0=c0|c1=-1*c0", "1", "measured", 1000, 0},
		{"bounded", "anullsrc=r=48000:cl=mono", "122", "measured", 120000, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			src := clipWithLevels(t, tc.audio, tc.duration)
			got, err := mediaflow.InspectReferenceAudio(t.Context(), src)
			if err != nil || got.Status != tc.status || got.MeasuredMS < int64(tc.length) || got.MeasuredMS > int64(tc.length+24) || len(got.Quiet) != tc.quiet {
				t.Fatal(got, err)
			}
			if tc.name == "bounded" && (got.EndMS > 120000 || got.VideoMS != 122000) {
				t.Fatal(got)
			}
		})
	}
}
