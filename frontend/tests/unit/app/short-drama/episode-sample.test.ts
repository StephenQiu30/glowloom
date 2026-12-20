import { it, expect, jest, beforeEach } from "@jest/globals";
import { mockFn, resetTestMocks } from "../../../test-mocks";
const timeline = mockFn();
jest.doMock("@/api/agent", () => ({ assembleAgentEpisodeTimeline: timeline }));
const { assembleSample, samplePin, liveSample } =
  require("@/app/short-drama/episode-sample") as typeof import("@/app/short-drama/episode-sample");
const params = { pid: "p", eid: "episode" },
  shots = ["a", "b", "c"].map((id, i) => ({
    node_id: id,
    asset_id: "video-" + id,
    shot_digest: id.repeat(64),
    revision: i + 1,
    status: "ready",
  }));
const chosen = [samplePin(shots[2])!, samplePin(shots[0])!];
const sample = liveSample(shots, chosen);
const input = { commands: ["group"], continuity: "pinned", sample };
const preview = {
  canvas_id: "canvas",
  digest: "cut",
  shots: [shots[0], shots[2]],
};
beforeEach(() => resetTestMocks());
it("only pins adopted sources in original order and excludes changed takes", () => {
  expect(sample.map((p) => p.node_id)).toEqual(["a", "c"]);
  for (const change of [
    { shot_digest: "edited" },
    { asset_id: "new" },
    { revision: 6 },
    { status: "needs_review" },
  ]) {
    expect(liveSample([{ ...shots[0], ...change }, shots[2]], sample)).toEqual([
      chosen[0],
    ]);
  }
});
it("commits only the reviewed pair and reopens without a second write", async () => {
  const committed = { ...preview, timeline_node_id: "timeline" };
  timeline.mockResolvedValueOnce(preview).mockResolvedValue(committed);
  await expect(assembleSample(params, input, "canvas")).resolves.toEqual(
    committed,
  );
  expect(timeline.mock.calls[1][1]).toEqual({ ...input, digest: "cut" });
  await expect(assembleSample(params, input, "canvas")).resolves.toEqual(
    committed,
  );
  expect(timeline).toHaveBeenCalledTimes(3);
});
it("rejects substitutions, changed order and missing cuts on export without committing", async () => {
  timeline
    .mockResolvedValueOnce({ ...preview, shots: shots.slice(0, 2) })
    .mockResolvedValueOnce({ ...preview, shots: [...preview.shots].reverse() })
    .mockResolvedValueOnce(preview);
  for (const mode of ["create", "create", "check"] as const)
    await expect(
      assembleSample(params, input, "canvas", undefined, mode),
    ).rejects.toThrow();
  expect(timeline).toHaveBeenCalledTimes(3);
});
