import type { Timeline, TimelineClip } from "./timeline-model";
import type { CaptionCue } from "./timeline-captions";

export type RecognitionResult = {
  text: string;
  chunks?: { text: string; timestamp: [number | null, number | null] }[];
};
export type RecognitionRequest = { samples: Float32Array; language: string };
export type RecognitionResponse =
  | { type: "progress"; message: string; percent?: number }
  | { type: "result"; result: RecognitionResult }
  | { type: "error"; message: string };

export function recognitionTargets(
  timeline: Timeline,
  selected: string | null,
) {
  const clips = timeline.clips
    .filter((c) => c.kind === "video" || c.kind === "audio")
    .sort((a, b) => a.start_ms - b.start_ms);
  const current = clips.find((c) => c.id === selected);
  const tracks = timeline.tracks.flatMap((t, index) => {
    const items = clips.filter((c) => c.track_id === t.id);
    return items.length
      ? [
          {
            id: t.id,
            label: `${index + 1} · ${t.label}（${items.length} 段）`,
            clips: items,
          },
        ]
      : [];
  });
  if (current)
    tracks.unshift({
      id: current.id,
      label: "所选片段 · " + current.title,
      clips: [current],
    });
  return tracks;
}

export function recognitionSignature(clips: TimelineClip[]) {
  return JSON.stringify(
    clips.map((c) => [
      c.id,
      c.track_id,
      c.asset_id,
      c.node_id,
      c.asset_sha256,
      c.start_ms,
      c.duration_ms,
      c.source_start_ms,
    ]),
  );
}
export function conflictsWithCaption(timeline: Timeline, cue: CaptionCue) {
  return timeline.clips.some(
    (c) =>
      c.kind === "subtitle" &&
      c.start_ms < cue.to &&
      cue.from < c.start_ms + c.duration_ms,
  );
}

// Timestamps returned by Whisper are relative to this decoded, trimmed PCM window.
export function recognitionCues(
  result: RecognitionResult,
  clip: TimelineClip,
  offsetMS: number,
  lengthMS: number,
) {
  const start = clip.start_ms + offsetMS;
  const end = Math.min(clip.start_ms + clip.duration_ms, start + lengthMS);
  const chunks = result.chunks?.length
    ? result.chunks
    : [{ text: result.text, timestamp: [0, null] }];
  const cues: CaptionCue[] = [];
  let cursor = start;
  for (const {
    text,
    timestamp: [a, b],
  } of chunks) {
    const from =
      a === null ? cursor : Math.max(cursor, start + Math.round(a * 1000));
    const to = b === null ? end : Math.min(end, start + Math.round(b * 1000));
    if (
      !text.trim() ||
      !Number.isFinite(from) ||
      !Number.isFinite(to) ||
      to - from < 100
    )
      continue;
    cues.push({ from, to, text: text.trim() });
    cursor = to;
  }
  return cues;
}
export function hasSignal(samples: Float32Array) {
  let power = 0;
  for (const value of samples) power += value * value;
  // Suppress silence and corrupt buffers before loading any model weights.
  return Number.isFinite(power) && power > samples.length * 1e-8;
}
