import { expect, it } from "@jest/globals";
import {
  editTimeline,
  emptyTimelineConfig,
  readTimeline,
} from "@/components/canvas-editor/timeline/timeline-model";
import {
  recognitionTargets,
  recognitionSignature,
  recognitionCues,
  conflictsWithCaption,
  hasSignal,
} from "@/components/canvas-editor/timeline/timeline-recognition";
function source() {
  const video = editTimeline(emptyTimelineConfig(), {
    type: "add",
    assets: [
      { asset: { id: crypto.randomUUID(), kind: "video", duration_ms: 5000 } },
    ],
  });
  const next = editTimeline(video, {
    type: "add",
    assets: [
      { asset: { id: crypto.randomUUID(), kind: "audio", duration_ms: 12000 } },
    ],
  });
  return editTimeline(next, {
    type: "clip",
    id: next.clips[1].id,
    patch: { start_ms: 1200, source_start_ms: 3800, duration_ms: 2500 },
  });
}
it("轨道和选中片段是独立识别范围，字幕或图片不参与取音", () => {
  const before = source();
  const current = editTimeline(before, {
    type: "captions",
    entries: [{ from: 0, to: 500, text: "前情" }],
  });
  const choices = recognitionTargets(current, current.clips[1].id);
  expect(choices).toHaveLength(3);
  expect(choices[0].clips.map((c) => c.id)).toEqual([before.clips[1].id]);
  expect(recognitionTargets(current, current.clips[2].id)).toHaveLength(2);
  expect(recognitionTargets(emptyTimelineConfig(), null)).toEqual([]);
});
it("源片段已裁切，按时间线起点映射对齐，限制重叠、空白和越界", () => {
  const clip = source().clips[1];
  const cues = recognitionCues(
    {
      text: "",
      chunks: [
        { text: " 你好 ", timestamp: [0, 0.75] },
        { text: " ", timestamp: [0.75, 0.9] },
        { text: "世界", timestamp: [0.64, 4.5] },
        { text: "越界", timestamp: [4.5, null] },
      ],
    },
    clip,
    300,
    1900,
  );
  expect(cues).toEqual([
    { from: 1500, to: 2250, text: "你好" },
    { from: 2250, to: 3400, text: "世界" },
  ]);
  expect(recognitionCues({ text: "全句" }, clip, 2100, 1300)).toEqual([
    { from: 3300, to: 3700, text: "全句" },
  ]);
  expect(
    recognitionCues(
      { text: "幻觉", chunks: [{ text: "幻觉", timestamp: [NaN, Infinity] }] },
      clip,
      0,
      2500,
    ),
  ).toEqual([]);
  expect(recognitionCues({ text: "" }, clip, 0, 2500)).toEqual([]);
});
it("持久化前复核取音区间、素材和字幕冲突，保留已有字幕", () => {
  const timeline = source(),
    clip = timeline.clips[1];
  const key = recognitionSignature([clip]);
  expect(recognitionSignature([{ ...clip, title: "新名字" }])).toBe(key);
  for (const patch of [
    { source_start_ms: 100 },
    { duration_ms: 100 },
    { start_ms: 0 },
    { asset_id: crypto.randomUUID() },
  ])
    expect(recognitionSignature([{ ...clip, ...patch }])).not.toBe(key);
  const entries = recognitionCues({ text: "观众朋友" }, clip, 0, 2000);
  const current = editTimeline(timeline, {
    type: "captions",
    entries: [{ from: 0, to: 1200, text: "前情" }],
  });
  expect(conflictsWithCaption(current, entries[0])).toBe(false);
  expect(conflictsWithCaption(current, { ...entries[0], from: 1199 })).toBe(
    true,
  );
  const next = readTimeline(
    editTimeline(current, { type: "captions", entries }),
  );
  expect(
    next.clips.filter((c) => c.kind === "subtitle").map((c) => c.text),
  ).toEqual(["前情", "观众朋友"]);
});
it("静音与损坏的 PCM 不送入模型", () => {
  expect(hasSignal(new Float32Array(16000))).toBe(false);
  expect(hasSignal(new Float32Array([NaN, Infinity]))).toBe(false);
  expect(hasSignal(new Float32Array([0.05, -0.56]))).toBe(true);
});
