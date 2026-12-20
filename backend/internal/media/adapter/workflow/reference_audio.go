package workflow

import (
	"bufio"
	"bytes"
	"context"
	"math"
	"os/exec"
	"strconv"
	"strings"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

const (
	referenceWindowSamples = 2400
	samplesPerMS           = 48
	quietPeakDB            = -50
	minQuietMS             = 300
	signalLimitMS          = 120_000
	maxQuietIntervals      = 24
)

// SignalInterval is a half-open interval in the source container's timeline.
type SignalInterval struct {
	StartMS int64 `json:"start_ms"`
	EndMS   int64 `json:"end_ms"`
}

// ReferenceAudio describes only measured peak levels on the first audio stream.
// Gaps, other streams and audio beyond the limit are never classified as silence.
type ReferenceAudio struct {
	Status            string           `json:"status"`
	Stream            string           `json:"stream"`
	VideoMS           int64            `json:"video_ms"`
	WindowMS          int64            `json:"window_ms"`
	PeakThresholdDBFS int              `json:"peak_threshold_dbfs"`
	MinimumMS         int              `json:"minimum_ms"`
	StartMS           int64            `json:"start_ms"`
	EndMS             int64            `json:"end_ms"`
	MeasuredMS        int64            `json:"measured_ms"`
	Quiet             []SignalInterval `json:"quiet"`
	Omitted           int              `json:"omitted"`
}

// InspectReferenceAudio measures the first two minutes at most. FFmpeg writes only
// timestamps and aggregate statistics to the pipe, never samples or transcripts.
func InspectReferenceAudio(ctx context.Context, source *application.Downloaded) (ReferenceAudio, error) {
	var result ReferenceAudio
	if err := ctx.Err(); err != nil {
		return result, err
	}
	facts, err := (FFProber{}).Probe(ctx, source)
	if err != nil {
		return result, err
	}
	if facts.Kind != domain.KindVideo || facts.DurationMS == nil {
		return result, ErrUnsupportedMedia
	}
	result = ReferenceAudio{Status: "absent", Stream: "a:0", VideoMS: int64(*facts.DurationMS), WindowMS: referenceWindowSamples / samplesPerMS, PeakThresholdDBFS: quietPeakDB, MinimumMS: minQuietMS, Quiet: []SignalInterval{}}
	if facts.AudioChannels == nil {
		return result, ctx.Err()
	}
	result.Status = "unavailable"
	// Keep channels separate so out-of-phase stereo cannot masquerade as silence.
	const filter = `atrim=end=120,aresample=48000,asetnsamples=n=2400:pad=0,asettb=1/48000,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level+Number_of_samples,ametadata=mode=print:file='pipe\:1'`
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file,pipe", "-threads", "1", "-filter_threads", "1", "-i", source.File.Name(), "-map", "0:a:0", "-af", filter, "-f", "null", "-")
	var stats probeOutput
	cmd.Stdout = &stats
	err = cmd.Run()
	if ctx.Err() != nil {
		return result, ctx.Err()
	}
	if err != nil || stats.overflow {
		return result, nil
	}
	measured, ok := readLevels(stats.Bytes(), result)
	if !ok {
		return result, nil
	}
	return measured, ctx.Err()
}

func levelValue(scan *bufio.Scanner, key string) (float64, bool) {
	if !scan.Scan() {
		return 0, false
	}
	raw, ok := strings.CutPrefix(scan.Text(), "lavfi.astats.Overall."+key+"=")
	if !ok {
		return 0, false
	}
	v, err := strconv.ParseFloat(raw, 64)
	return v, err == nil && !math.IsNaN(v) && !math.IsInf(v, 1)
}

func readLevels(raw []byte, result ReferenceAudio) (ReferenceAudio, bool) {
	scan := bufio.NewScanner(bytes.NewReader(raw))
	var total, first, end, quiet int64
	limit := min(result.VideoMS, signalLimitMS) * samplesPerMS
	flush := func() {
		if quiet >= minQuietMS*samplesPerMS {
			if len(result.Quiet) < maxQuietIntervals {
				result.Quiet = append(result.Quiet, SignalInterval{StartMS: (end - quiet) / samplesPerMS, EndMS: end / samplesPerMS})
			} else {
				result.Omitted++
			}
		}
		quiet = 0
	}
	for scan.Scan() {
		line := scan.Text()
		_, pts, ok := strings.Cut(line, "pts:")
		if !ok || !strings.HasPrefix(line, "frame:") {
			return result, false
		}
		ticks, _, ok := strings.Cut(pts, "pts_time:")
		start, err := strconv.ParseInt(strings.TrimSpace(ticks), 10, 64)
		if !ok || err != nil || start < end {
			return result, false
		}
		if start >= limit {
			break
		}
		level, ok := levelValue(scan, "Peak_level")
		if !ok {
			return result, false
		}
		n, ok := levelValue(scan, "Number_of_samples")
		if !ok || n < 1 || n > referenceWindowSamples || math.Trunc(n) != n {
			return result, false
		}
		if total == 0 {
			first = start
		}
		if start != end || level > quietPeakDB {
			flush()
		}
		count := min(int64(n), limit-start)
		total += count
		if level <= quietPeakDB {
			quiet += count
		}
		end = start + count
	}
	if scan.Err() != nil || total < samplesPerMS {
		return result, false
	}
	flush()
	result.Status = "measured"
	result.StartMS, result.EndMS, result.MeasuredMS = first/samplesPerMS, end/samplesPerMS, total/samplesPerMS
	return result, true
}
