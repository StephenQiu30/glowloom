import { expect, it } from "@jest/globals";
import {
  editTimeline,
  emptyTimelineConfig,
  readTimeline,
} from "@/components/canvas-editor/timeline/timeline-model";
import {
  captionMediaEnd,
  nextCaption,
  parseCaptions,
} from "@/components/canvas-editor/timeline/timeline-captions";

function project(kind = "video") {
  return editTimeline(emptyTimelineConfig(), {
    type: "add",
    assets: [{ asset: { id: crypto.randomUUID(), kind, duration_ms: 5000 } }],
  });
}
const cue = { from: 300, to: 1275, text: "雨停了。" };

it("SRT 和 WebVTT 按毫秒导入，同一个操作完成建轨和多行写入", async () => {
  const srt = await parseCaptions(
    "\ufeff1\r\n00:00:00,300 --> 00:00:01,275\r\n雨停了。\r\n\r\n2\r\n00:00:02,000 --> 00:00:03,000\r\n信\r\n送到了。",
  );
  const vtt = await parseCaptions(
    "WEBVTT\n\n00:00.300 --> 00:01.275\n雨停了。\n\n00:02.000 --> 00:03.000\n信\n送到了。\n",
  );
  expect(srt).toEqual([cue, { from: 2000, to: 3000, text: "信\n送到了。" }]);
  expect(vtt).toEqual(srt);
  const source = project();
  const result = editTimeline(source, { type: "captions", entries: srt });
  expect(source.tracks).toHaveLength(1);
  expect(result.imported_assets).toEqual(source.imported_assets);
  expect(result.tracks[1].kind).toBe("subtitle");
  expect(
    result.clips
      .slice(1)
      .map((c) => [c.start_ms, c.duration_ms, c.text, c.asset_id, c.track_id]),
  ).toEqual([
    [300, 975, cue.text, undefined, result.tracks[1].id],
    [2000, 1000, "信\n送到了。", undefined, result.tracks[1].id],
  ]);
  expect(readTimeline(JSON.parse(JSON.stringify(result)))).toEqual(result);
});
it("下一个字幕从播放头或已有字幕结束处开始，避开后续片段", () => {
  const result = editTimeline(project("audio"), {
    type: "captions",
    entries: [cue, { ...cue, from: 3000, to: 5000 }],
  });
  expect(captionMediaEnd(result)).toBe(5000);
  expect(nextCaption(result, 505)).toEqual({ from: 1275, to: 3000, text: "" });
  expect(nextCaption(result, 4870)).toEqual({ from: 0, to: 300, text: "" });
  const updated = editTimeline(result, {
    type: "captions",
    entries: [{ ...cue, from: 1275, to: 3000 }],
  });
  expect(updated.tracks).toEqual(result.tracks);
  expect(updated.tracks.filter((t) => t.kind === "subtitle")).toHaveLength(1);
});
it("拒绝部分解析、覆盖既有字幕、锁定轨、空白字幕、越界和无音视频的导入", async () => {
  await expect(
    parseCaptions(
      "00:00:00,000 --> 00:00:01,000\n已有\n\n时间错误 --> 00:00:01,010\n第二行",
    ),
  ).rejects.toThrow();
  await expect(parseCaptions("没有字幕")).rejects.toThrow();
  const result = editTimeline(project(), { type: "captions", entries: [cue] });
  const locked = editTimeline(result, {
    type: "track",
    id: result.tracks[1].id,
    patch: { locked: true },
  });
  expect(() =>
    editTimeline(locked, { type: "captions", entries: [cue] }),
  ).toThrow(/锁定/);
  expect(() =>
    editTimeline(project("image"), { type: "captions", entries: [cue] }),
  ).toThrow(/视频或音频/);
  for (const entries of [
    [],
    [cue],
    [{ ...cue, from: 1800, to: 5001 }],
    [{ ...cue, to: 350 }],
    [{ ...cue, text: " " }],
    [{ ...cue, from: 2000, to: 3300 }, cue],
  ]) {
    expect(() => editTimeline(result, { type: "captions", entries })).toThrow();
    expect(result.clips).toHaveLength(2);
  }
});

it("修改一条字幕保留片段、轨道和素材身份，撤回时不影响其他片段", () => {
  const initial = editTimeline(project(), { type: "captions", entries: [cue] });
  const original = initial.clips[1];
  const updated = editTimeline(initial, {
    type: "captions",
    entries: [{ from: 1450, to: 2200, text: "邮局重新营业。" }],
    replaceID: original.id,
  });
  expect(updated.clips[0]).toEqual(initial.clips[0]);
  expect(updated.clips[1]).toEqual({
    ...original,
    title: "邮局重新营业。",
    text: "邮局重新营业。",
    start_ms: 1450,
    duration_ms: 750,
  });
  expect(
    editTimeline(updated, { type: "remove", id: original.id }).clips,
  ).toEqual([initial.clips[0]]);
  expect(() =>
    editTimeline(initial, {
      type: "captions",
      entries: [cue],
      replaceID: initial.clips[0].id,
    }),
  ).toThrow(/重新选择/);
});
