import { act, renderHook } from "@testing-library/react";
import { expect, it } from "@jest/globals";
import { useCanvasViewState } from "@/components/canvas-editor/hooks/use-canvas-view-state";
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
