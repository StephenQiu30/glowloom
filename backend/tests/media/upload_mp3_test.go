package media_test

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

func TestUploadMP3WithoutID3(t *testing.T) {
	for _, tc := range []struct{ rate, bitrate string }{{"44100", "128k"}, {"48000", "320k"}, {"22050", "64k"}, {"11025", "32k"}} {
		t.Run(tc.rate, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "untagged.mp3")
			cmd := exec.CommandContext(t.Context(), "ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2.1", "-ar", tc.rate, "-b:a", tc.bitrate, "-id3v2_version", "0", "-write_xing", "0", path)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("encode fixture: %v %s", err, out)
			}
			data, err := os.ReadFile(path)
			if err != nil || len(data) < 8192 || bytes.HasPrefix(data, []byte("ID3")) {
				t.Fatalf("invalid MP3 fixture: %v", err)
			}
			file, err := mediaapp.ReadUpload(t.Context(), bytes.NewReader(data), "角色样音.mp3")
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = file.Close() }()
			if file.MIMEType != "audio/mpeg" || file.Size != int64(len(data)) {
				t.Fatalf("file = %s, %d", file.MIMEType, file.Size)
			}
			probe, err := (mediaflow.FFProber{}).Probe(t.Context(), file)
			if err != nil || probe.Kind != domain.KindAudio || probe.Extension != "mp3" || probe.Codec == nil || *probe.Codec != "mp3" || probe.DurationMS == nil || *probe.DurationMS < 2000 || *probe.DurationMS > 3000 {
				t.Fatalf("probe: %+v, %v", probe, err)
			}
			for _, input := range []struct {
				name string
				data []byte
			}{
				{"wrong.wav", data}, {"truncated.mp3", data[:24]}, {"single-header.mp3", append(bytes.Clone(data[:4]), make([]byte, 2048)...)}, {"invalid-rate.mp3", bytes.Repeat([]byte{0xff, 0xfb, 0xfc, 0x40}, 512)}, {"reserved.mp3", bytes.Repeat([]byte{0xff, 0xeb, 0x90, 0x40}, 512)}, {"fake.mp3", []byte("not an audio stream")},
			} {
				if invalid, err := mediaapp.ReadUpload(t.Context(), bytes.NewReader(input.data), input.name); !errors.Is(err, mediaapp.ErrUnsupportedUpload) {
					if invalid != nil {
						_ = invalid.Close()
					}
					t.Fatalf("%s: %v", input.name, err)
				}
			}
		})
	}
}
