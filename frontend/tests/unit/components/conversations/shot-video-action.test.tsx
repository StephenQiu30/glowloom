import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn } from "../../../test-mocks";

const prepare = mockFn();
jest.doMock("@/api/agent", () => ({ prepareAgentShotVideo: prepare }));
const { ShotVideoAction } =
  require("@/components/conversations/shot-video-action") as typeof import("@/components/conversations/shot-video-action");
const props = {
  projectID: "10000000-0000-4000-8000-000000000001",
  sessionID: "10000000-0000-4000-8000-000000000002",
  runID: "10000000-0000-4000-8000-000000000003",
  canvasID: "10000000-0000-4000-8000-000000000004",
  nodeID: "10000000-0000-4000-8000-000000000005",
  shotID: "10000000-0000-4000-8000-000000000006",
  title: "递票",
};
const result = {
  canvas_id: props.canvasID,
  source_node_id: props.nodeID,
  shot_id: props.shotID,
  video_node_id: "10000000-0000-4000-8000-000000000007",
};
afterEach(() => {
  cleanup();
  prepare.mockReset();
});
it("准备分镜草稿时只提交原运行与选中节点，并按已核对的回执打开生成器", async () => {
  prepare
    .mockResolvedValueOnce({ ...result, canvas_id: props.projectID })
    .mockResolvedValueOnce(result);
  render(<ShotVideoAction {...props} />);
  const action = screen.getByRole("button", { name: "准备「递票」视频草稿" });
  fireEvent.click(action);
  await screen.findByRole("alert");
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(action);
  const open = await screen.findByRole("link", {
    name: "打开「递票」视频草稿",
  });
  expect(open.getAttribute("href")).toBe(
    `/canvas?canvas_id=${props.canvasID}&node_id=${result.video_node_id}`,
  );
  expect(prepare.mock.calls).toEqual(
    Array(2).fill([
      {
        pid: props.projectID,
        sid: props.sessionID,
        rid: props.runID,
        node: props.nodeID,
      },
    ]),
  );
});
