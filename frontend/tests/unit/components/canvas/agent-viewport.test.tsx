import { act, renderHook } from "@testing-library/react";
import { expect, it } from "@jest/globals";
import { useCanvasViewState } from "@/components/canvas-editor/hooks/use-canvas-view-state";
import { useCanvasSceneFocus } from "@/components/canvas/hooks/use-canvas-scene-focus";
import {
  agentFrameNodeIDs,
  fitCanvasNodes,
} from "@/components/canvas-editor/lib/canvas-viewport";

const nodes = [0, 1, 2].map((i) => ({
  id: String(i),
  type: "image" as const,
  title: "图片",
  position: { x: i * 480, y: 120 },
  width: 320,
  height: 320,
}));
const nodeById = new Map(nodes.map((n) => [n.id, n]));
const initial = {
  nodes,
  viewport: { x: 0, y: 0, k: 1 },
  backgroundMode: "dots" as const,
  showImageInfo: false,
};
const desktop = { width: 1600, height: 900 };
const docked = { width: 1184, height: 900 };
const scene = {
  canvasId: "room",
  focusNodeId: "shot",
  createdNodeIds: ["shot", "other"],
  createdCount: 2,
};
it("接管和分镜回执同帧到达时保留位置，手动定位和恢复跟随仍然有效", () => {
  const { result } = renderHook(() => useCanvasSceneFocus("room"));
  const receive = result.current.onScene;
  act(() => {
    result.current.pause();
    receive(scene);
  });
  expect(result.current.nodeID).toBeUndefined();
  expect(result.current.hasLatest).toBe(true);
  act(() => receive({ ...scene, focusRequest: "visit" }));
  expect(result.current.nodeID).toBe("shot");
  expect(result.current.focusRequest).toBe("visit");
  expect(result.current.createdNodeIDs).toBeUndefined();
  act(() =>
    receive({ ...scene, focusNodeId: "next", createdNodeIds: ["next"] }),
  );
  expect(result.current.nodeID).toBe("shot");
  act(() => receive({ ...scene, canvasId: "unrelated" }));
  act(() => result.current.resume());
  expect(result.current.nodeID).toBe("next");
  expect(result.current.createdNodeIDs).toEqual(["next"]);
  expect(result.current.paused).toBe(false);
  act(() => receive(scene));
  expect(result.current.nodeID).toBe("shot");
  expect(result.current.createdNodeIDs).toEqual(scene.createdNodeIds);
});

it("先收到回执再接管时丢弃待取景请求，恢复跟随可以回到相同一批", () => {
  const { result } = renderHook(() => useCanvasSceneFocus("room"));
  act(() => {
    result.current.onScene(scene);
    result.current.pause();
  });
  expect(result.current.nodeID).toBeUndefined();
  act(() => result.current.resume());
  expect(result.current.nodeID).toBe("shot");
  expect(result.current.focusRequest).toBeTruthy();
});

it("短剧画布手动接管后忽略后续自动定位，保留显式定位和普通链接", () => {
  const auto = { nodeID: "shot", request: "auto", automatic: true };
  const { result, rerender } = renderHook(
    ({ id, focus }: { id: string; focus?: typeof auto }) =>
      useCanvasSceneFocus("room", id, focus),
    {
      initialProps: { id: "shot", focus: auto } as {
        id: string;
        focus?: typeof auto;
      },
    },
  );
  expect(result.current.nodeID).toBe("shot");
  act(() => result.current.pause());
  rerender({ id: "next", focus: { ...auto, nodeID: "next" } });
  expect(result.current.nodeID).toBeUndefined();
  rerender({
    id: "next",
    focus: { nodeID: "next", request: "visit", automatic: false },
  });
  expect(result.current.nodeID).toBe("next");
  expect(result.current.focusRequest).toBe("visit");
  rerender({ id: "deep-link" });
  expect(result.current.nodeID).toBe("deep-link");
});

it("列表返回画布不重放旧的定位请求，用户仍能主动回到最新回执", () => {
  const { result, rerender } = renderHook(
    (canvas: boolean) =>
      useCanvasSceneFocus("room", undefined, undefined, canvas),
    { initialProps: true },
  );
  act(() => result.current.onScene({ ...scene, focusRequest: "click" }));
  expect(result.current.nodeID).toBe("shot");
  act(() => result.current.pause());
  rerender(false);
  rerender(true);
  expect(result.current.nodeID).toBeUndefined();
  expect(result.current.focusRequest).toBeUndefined();
  expect(result.current.hasLatest).toBe(true);
  act(() => result.current.resume());
  expect(result.current.nodeID).toBe("shot");
  expect(result.current.focusRequest).not.toBe("click");
});

it("自动展示正文时只取景，图片到达后同时展示唯一的来源文本", () => {
  const draft = { id: "draft", type: "text" as const };
  const graph = {
    nodes: [draft, ...nodes],
    connections: [{ fromNodeId: draft.id, toNodeId: "1" }],
  };
  expect(agentFrameNodeIDs(graph, "draft")).toEqual(["draft"]);
  expect(agentFrameNodeIDs(graph, "1")).toEqual(["draft", "1"]);
  expect(agentFrameNodeIDs(graph, "pending")).toBeUndefined();
  graph.connections.push({ fromNodeId: "0", toNodeId: "1" });
  expect(agentFrameNodeIDs(graph, "1")).toBeUndefined();
});
it("助手开合持续聚焦整批节点，手动移动后停止自动取景", () => {
  const { result, rerender } = renderHook(
    (size) => useCanvasViewState({ initial, size, nodeById, hasRail: true }),
    { initialProps: desktop },
  );
  act(() => result.current.frameBatch(nodes));
  const full = result.current.view.viewport;
  rerender(docked);
  expect(result.current.view.viewport).toEqual(
    fitCanvasNodes(nodes, docked, true),
  );
  rerender(desktop);
  expect(result.current.view.viewport).toEqual(full);
  const manual = { x: 111, y: 90, k: 1.2 };
  act(() => {
    result.current.previewViewport(manual);
    result.current.setViewport(manual);
  });
  expect(result.current.view.viewport).toEqual(manual);
  rerender(docked);
  expect(result.current.view.viewport).toEqual({ ...manual, x: 111 - 208 });
});
it("助手收起时恢复靠右节点和生成器的原始视口", () => {
  const focus = nodes[2]!;
  const { result, rerender } = renderHook(
    (size) =>
      useCanvasViewState({
        initial,
        size,
        nodeById,
        focus,
        generator: focus,
        hasRail: true,
      }),
    { initialProps: desktop },
  );
  const manual = { x: 240, y: 305, k: 1 };
  act(() => result.current.setViewport(manual));
  rerender(docked);
  expect(
    result.current.view.viewport.x + focus.position.x + focus.width,
  ).toBeLessThanOrEqual(docked.width - 48);
  expect(result.current.view.viewport.y).toBe(manual.y);
  rerender(desktop);
  expect(result.current.view.viewport).toEqual(manual);
});
