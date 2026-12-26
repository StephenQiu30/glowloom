import type { Timeline, TimelineClip } from "./timeline-model";

export type CaptionCue = { from: number; to: number; text: string };

export function captionMediaEnd(timeline: Timeline) {
  return timeline.clips.reduce(
    (end, c) =>
      c.kind === "video" || c.kind === "audio"
        ? Math.max(end, c.start_ms + c.duration_ms)
        : end,
    0,
  );
}

export function captionCue(clip: TimelineClip): CaptionCue {
  return {
    from: clip.start_ms,
    to: clip.start_ms + clip.duration_ms,
    text: clip.text,
  };
}

export function nextCaption(
  timeline: Timeline,
  playhead: number,
): CaptionCue | undefined {
  const end = captionMediaEnd(timeline);
  const clips = timeline.clips
    .filter((c) => c.kind === "subtitle")
    .sort((a, b) => a.start_ms - b.start_ms);
  // Start at the playhead when possible. Never silently push a later cue out of sync.
  const gap = (from: number) => {
    for (const clip of clips) {
      if (Math.min(end, clip.start_ms) - from >= 100)
        return {
          from,
          to: Math.min(from + 3000, clip.start_ms, end),
          text: "",
        };
      from = Math.max(from, clip.start_ms + clip.duration_ms);
    }
    if (end - from >= 100)
      return { from, to: Math.min(from + 3000, end), text: "" };
  };
  return gap(Math.round(playhead)) ?? gap(0);
}

export function captionPatch(cue: CaptionCue, end: number) {
  const text = cue.text.trim();
  if (!text || [...text].length > 10000)
    throw new Error("每条字幕需包含 1 至 10000 个字");
  if (
    !Number.isSafeInteger(cue.from) ||
    !Number.isSafeInteger(cue.to) ||
    cue.from < 0 ||
    cue.to - cue.from < 100
  )
    throw new Error("字幕时长不能少于 0.1 秒");
  if (cue.to > end) throw new Error("字幕超出视频或音频时长");
  return {
    text,
    title: [...text.replace(/\s+/gu, " ")].slice(0, 128).join(""),
    start_ms: cue.from,
    duration_ms: cue.to - cue.from,
  };
}

export async function parseCaptions(raw: string): Promise<CaptionCue[]> {
  const { parse } = await import("@plussub/srt-vtt-parser");
  const input = raw
    .replace(/^\uFEFF/u, "")
    .replace(/\r\n?/gu, "\n")
    .trim();
  const timings = input.split("\n").filter((line) => line.includes("-->"));
  if (timings.length > 1000) throw new Error("一次最多导入 1000 条字幕");
  try {
    // A partial parse would silently drop a cue. Require an entry for every time range.
    const { entries } = parse(input);
    if (!entries.length || entries.length !== timings.length) throw new Error();
    return entries.map(({ from, to, text }) => ({
      from,
      to,
      text: text.trim(),
    }));
  } catch {
    throw new Error("未能完整读取字幕，请检查 SRT 或 WebVTT 文件");
  }
}
