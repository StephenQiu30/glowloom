import { expect, it, jest } from "@jest/globals";
jest.mock("@/api/script", () => ({ getScriptVersionSourceText: jest.fn() }));
const draft = (start = 2) =>
  ({
    version_id: "v",
    candidate: {
      version_id: "v",
      boundaries: [
        { span_start: 0, span_end: 2 },
        { span_start: start, span_end: 4 },
      ],
    },
  }) as API.EpisodeView;
it("拒绝跨版本与分集缺口、重叠", async () => {
  const { partition } = await import("@/app/short-drama/script-analysis");
  expect(() => partition(draft(), "p", "other")).toThrow();
  for (const start of [1, 3])
    expect(() => partition(draft(start), "p", "v")).toThrow();
});
it("按码点还原分集原文", async () => {
  const { inspectBook, partition } =
    await import("@/app/short-drama/script-analysis");
  expect(
    inspectBook(partition(draft(), "p", "v"), Array.from("🌊夜天明")).map(
      (x) => x.lines,
    ),
  ).toEqual([["🌊夜"], ["天明"]]);
});
it("跨页内容变动时终止解析", async () => {
  const { readBook } = await import("@/app/short-drama/script-analysis");
  const source = (await import("@/api/script"))
    .getScriptVersionSourceText as unknown as jest.Mock<() => Promise<unknown>>;
  source
    .mockResolvedValueOnce({
      script_version_id: "v",
      span_start: 0,
      span_end: 65536,
      text: "水".repeat(65536),
      content_hash: "a",
    })
    .mockResolvedValueOnce({
      script_version_id: "v",
      span_start: 65536,
      span_end: 65537,
      text: "山",
      content_hash: "b",
    });
  await expect(
    readBook("p", "v", 65537, new AbortController().signal, jest.fn()),
  ).rejects.toThrow();
});
