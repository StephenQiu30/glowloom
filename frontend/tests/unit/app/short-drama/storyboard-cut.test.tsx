import { afterEach, expect, it, jest } from "@jest/globals";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { findFeedback, render } from "../../../feedback";
import { mockFn } from "../../../test-mocks";
import {
  newProductionBoard,
  productionBoards,
} from "@/components/canvas/drama-production";
import { boardClips, editBoard } from "@/components/canvas/drama-nodes";
import {
  serviceDocumentFromEditor,
  serviceGraph,
} from "@/components/canvas/service-graph";
import { replaceCanvasNodeAsset } from "@/components/canvas-editor/lib/canvas-asset-replacement";
import type { DramaStageContext } from "@/components/canvas/yjs-workspace";

const preview = mockFn();
jest.doMock("@/api/media", () => ({ getMediaPreview: preview }));
const { StoryboardCut } =
  require("@/app/short-drama/storyboard-cut") as typeof import("@/app/short-drama/storyboard-cut");

afterEach(() => {
  cleanup();
  preview.mockReset();
});

function setup() {
  const pid = crypto.randomUUID();
  const id = crypto.randomUUID();
  let dto: API.DocumentDTO = {
    id,
    project_id: pid,
    revision: "1",
    schema_version: 1,
    operation_version: 1,
    kind: "short_drama",
    permissions: { read: true, write: true },
    nodes: [],
    edges: [],
  };
  const board = newProductionBoard(serviceGraph(dto, id, pid), "雨夜");
  let graph = editBoard(board.graph, board.id, { type: "append" }).graph;
  const clips = boardClips(graph, board.id);
  const source = crypto.randomUUID();
  const asset = {
    id: source,
    project_id: pid,
    revision: 3,
    kind: "video",
    duration_ms: 1800,
  };
  preview.mockResolvedValue({ asset });
  graph.nodes = graph.nodes.map((node) =>
    node.id === clips[0].id
      ? replaceCanvasNodeAsset(node, {
          kind: "video",
          title: "开场",
          url: "",
          fileId: source,
          fileVersion: "3",
        })
      : node,
  );
  dto = serviceDocumentFromEditor(dto, graph);
  graph = serviceGraph(dto, id, pid);
  const change = jest.fn((next: typeof graph) => {
    graph = next;
    dto = serviceDocumentFromEditor(dto, graph);
  });
  const waitForSavedSnapshot = mockFn();
  const getDocumentEpoch = mockFn(() => "epoch");
  const scene = {
    client: {
      getSnapshot: () => ({ connected: true, writable: true, document: graph }),
      getDocumentEpoch,
      canAcceptConnectionGraph: () => true,
      canAccept: () => true,
      change,
      waitForSavedSnapshot,
    },
    graph,
    dto,
    writable: true,
    saveState: { state: "synced" },
  } as unknown as DramaStageContext;
  const onOpen = jest.fn();
  const view = render(
    <StoryboardCut
      scene={scene}
      board={productionBoards(graph)[0]}
      selection={null}
      onOpen={onOpen}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "多轨剪辑器" }));
  return {
    view,
    change,
    onOpen,
    waitForSavedSnapshot,
    asset,
    getDocumentEpoch,
    read: () => dto,
  };
}

const start = () =>
  fireEvent.click(screen.getByRole("button", { name: "开始剪辑（1/2）" }));

it("仅就绪片段默认勾选，取消不写入也不读取预览", () => {
  const { change, onOpen } = setup();
  expect(
    screen
      .getByRole("checkbox", { name: "片段 01" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    screen.getByRole("checkbox", { name: "片段 02" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "片段 01" }));
  expect(
    screen
      .getByRole("button", { name: "开始剪辑（0/2）" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(change).not.toHaveBeenCalled();
  expect(preview).not.toHaveBeenCalled();
  expect(onOpen).not.toHaveBeenCalled();
});

it("写入后若确认超时，仅重读已写入的工程并核对来源，不重复建工程", async () => {
  const { change, waitForSavedSnapshot, onOpen, read } = setup();
  waitForSavedSnapshot.mockRejectedValueOnce(new Error("保存尚未确认"));
  start();
  expect(await findFeedback("保存尚未确认")).toBeTruthy();
  expect(change).toHaveBeenCalledTimes(1);
  expect(onOpen).not.toHaveBeenCalled();
  const target = read().nodes!.filter((node) => node.node_type === "timeline");
  expect(target).toHaveLength(1);
  const matches = waitForSavedSnapshot.mock.calls[0][2];
  expect(matches(read())).toBe(true);
  const invalid = structuredClone(read());
  invalid.nodes!.find(
    (n) => n.id === target[0].id,
  )!.config!.timeline!.clips![0].asset_id = crypto.randomUUID();
  expect(matches(invalid)).toBe(false);
  waitForSavedSnapshot.mockResolvedValueOnce({ document: read() });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "确认保存并打开" }));
  });
  expect(preview).toHaveBeenCalledTimes(1);
  expect(waitForSavedSnapshot).toHaveBeenCalledTimes(2);
  expect(change).toHaveBeenCalledTimes(1);
  expect(onOpen).toHaveBeenCalledWith(target[0].id);
});

it("等待素材期间切换画布，或关闭整个分镜阶段，都不得落入新文档", async () => {
  const { view, change, asset, onOpen, getDocumentEpoch } = setup();
  preview.mockImplementationOnce(async () => {
    getDocumentEpoch.mockReturnValue("new-epoch");
    return { asset };
  });
  start();
  expect(await findFeedback("画布已切换")).toBeTruthy();
  expect(change).not.toHaveBeenCalled();
  getDocumentEpoch.mockReturnValue("epoch");
  start();
  const signal = preview.mock.calls[1][1].signal;
  view.unmount();
  await act(async () => {});
  expect(signal.aborted).toBe(true);
  expect(onOpen).not.toHaveBeenCalled();
  expect(change).not.toHaveBeenCalled();
});
