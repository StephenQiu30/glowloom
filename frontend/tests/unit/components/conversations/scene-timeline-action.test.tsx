import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn } from "../../../test-mocks";
const read = mockFn(),
  create = mockFn();
jest.doMock("@/api/agent", () => ({
  getAgentSceneTimeline: read,
  createAgentSceneTimeline: create,
}));
const { render, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { SceneTimelineAction } =
  require("@/components/conversations/scene-timeline-action") as typeof import("@/components/conversations/scene-timeline-action");
const id = (n: number) =>
  "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const nodes = ["站台", "递票", "离站"].map((title, i) => ({
  title,
  node_id: id(i + 5),
}));
const props = {
  projectID: id(1),
  sessionID: id(2),
  runID: id(3),
  canvasID: id(4),
  nodes,
};
const ready = {
  canvas_id: props.canvasID,
  digest: "a".repeat(64),
  shots: nodes.map((n) => ({
    ...n,
    status: "ready",
    revision: 1,
    duration_ms: 1200,
  })),
};
afterEach(() => {
  cleanup();
  read.mockReset();
  create.mockReset();
});
it("显示逐镜缺项，齐备后提交刚核对的版本并打开同一画布", async () => {
  read
    .mockResolvedValueOnce({
      ...ready,
      digest: undefined,
      shots: ready.shots.map((s, i) =>
        i === 1 ? { ...s, status: "not_adopted" } : s,
      ),
    })
    .mockResolvedValueOnce(ready);
  create.mockResolvedValueOnce({ ...ready, timeline_node_id: id(8) });
  render(<SceneTimelineAction {...props} />);
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "核对三镜素材" }));
  await screen.findByText(/第2镜 · 递票 · 待采用视频/);
  expect(screen.queryByRole("button", { name: "创建本场时间线" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新核对三镜素材" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "创建本场时间线" }),
  );
  expect(
    (await screen.findByRole("link", { name: "打开本场时间线" })).getAttribute(
      "href",
    ),
  ).toBe(`/canvas?canvas_id=${props.canvasID}&node_id=${id(8)}`);
  expect(create.mock.calls).toEqual([
    [
      { pid: props.projectID, sid: props.sessionID, rid: props.runID },
      { digest: ready.digest },
    ],
  ]);
});
it("拒绝镜序错位的回执，提交失败后重新读取采用状态", async () => {
  read
    .mockResolvedValueOnce({ ...ready, shots: [...ready.shots].reverse() })
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce({
      ...ready,
      digest: undefined,
      shots: ready.shots.map((s) => ({ ...s, status: "stale_asset" })),
    });
  create.mockRejectedValueOnce(new Error("conflict"));
  render(<SceneTimelineAction {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "核对三镜素材" }));
  await findFeedback();
  expect(screen.queryByRole("button", { name: "创建本场时间线" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "核对三镜素材" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "创建本场时间线" }),
  );
  await screen.findByText(/第2镜 · 递票 · 素材已变化/);
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByRole("button", { name: "创建本场时间线" })).toBeNull();
});
