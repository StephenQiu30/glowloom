import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn } from "../../../test-mocks";

const prepare = mockFn(),
  prepareImage = mockFn();
jest.doMock("@/api/agent", () => ({
  prepareAgentShotVideo: prepare,
  prepareAgentShotImage: prepareImage,
}));
const { render, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { ShotDraftActions } =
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
  prepareImage.mockReset();
});
it("准备分镜草稿时只提交原运行与选中节点，并按已核对的回执打开生成器", async () => {
  prepare
    .mockResolvedValueOnce({ ...result, canvas_id: props.projectID })
    .mockResolvedValueOnce(result);
  render(<ShotDraftActions {...props} />);
  const action = screen.getByRole("button", { name: "准备「递票」视频草稿" });
  fireEvent.click(action);
  await findFeedback();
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

it("首帧只打开与原镜头匹配的图片草稿，视频操作保持独立", async () => {
  const image = {
    canvas_id: props.canvasID,
    source_node_id: props.nodeID,
    shot_id: props.shotID,
    image_node_id: "10000000-0000-4000-8000-000000000008",
  };
  prepareImage
    .mockResolvedValueOnce({ ...image, shot_id: props.runID })
    .mockResolvedValueOnce(image);
  render(<ShotDraftActions {...props} />);
  const action = screen.getByRole("button", { name: "准备「递票」首帧草稿" });
  fireEvent.click(action);
  await findFeedback();
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(action);
  expect(
    (
      await screen.findByRole("link", { name: "打开「递票」首帧草稿" })
    ).getAttribute("href"),
  ).toBe(`/canvas?canvas_id=${props.canvasID}&node_id=${image.image_node_id}`);
  expect(prepareImage.mock.calls).toEqual(
    Array(2).fill([
      {
        pid: props.projectID,
        sid: props.sessionID,
        rid: props.runID,
        node: props.nodeID,
      },
    ]),
  );
  expect(prepare).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "准备「递票」视频草稿" }),
  ).toBeTruthy();
});
