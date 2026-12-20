import { expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react";
import {
  openingViewport,
  canvasDetail,
  overviewPaths,
} from "@/components/canvas-editor/lib/canvas-overview";
import { fitCanvasNodes } from "@/components/canvas-editor/lib/canvas-viewport";
import { CanvasOverview } from "@/components/canvas-editor/editor/canvas-overview";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";

const nodes = Array.from({ length: 10000 }, (_, i): CanvasNodeData => ({
  id: "n" + i,
  type: i % 2 ? "image" : "text",
  title: "节点" + i,
  position: { x: 150 + (i % 100) * 280, y: 132 + Math.floor(i / 100) * 200 },
  width: 240,
  height: 150,
}));
const normal = { x: 0, y: 0, k: 1 };
const stage = { width: 1440, height: 800 };
it("首次打开可操作的已有区域，小图仍完整取景，远离原点时至少显示第一个节点", () => {
  expect(openingViewport(nodes, stage, normal, true)).toBe(normal);
  const small = nodes.slice(0, 4);
  expect(openingViewport(small, stage, normal, true)).toEqual(
    fitCanvasNodes(small, stage, true),
  );
  const far = nodes.slice(6000);
  const start = openingViewport(far, stage, normal, true);
  expect(start.k).toBe(1);
  expect(far[0].position.y + start.y).toBeGreaterThan(80);
  expect(far[0].position.y + start.y + far[0].height).toBeLessThan(736);
});
it("万节点全景按类型批绘，选中、编辑、拖动和放大后保留实体组件", () => {
  const selected = new Set(["n90"]);
  const pinned = new Set(["n10", "n50"]);
  const { details, overview } = canvasDetail(nodes, 0.05, selected, pinned);
  expect(details.map((n) => n.id)).toEqual(["n10", "n50", "n90"]);
  expect(overview).toHaveLength(9997);
  const { container, unmount } = render(
    <CanvasOverview nodes={overview} selected={selected} onPress={jest.fn()} />,
  );
  expect(container.querySelectorAll("path").length).toBeLessThanOrEqual(2);
  expect(
    container.querySelectorAll("video,img,[contenteditable]"),
  ).toHaveLength(0);
  expect(
    container
      .querySelector("[data-canvas-overview]")
      ?.getAttribute("data-canvas-overview"),
  ).toBe("9997");
  unmount();
  const visible = nodes.slice(0, 24);
  expect(canvasDetail(visible, 1, selected, pinned).details).toBe(visible);
  expect(
    canvasDetail(nodes, 1, selected, pinned).details.length,
  ).toBeLessThanOrEqual(160);
  expect(
    canvasDetail(nodes, 0.05, new Set(nodes.map((n) => n.id)), new Set())
      .details,
  ).toHaveLength(0);
});
it("缩略图支持负坐标，只有短边过小时才扩展几何", () => {
  expect(
    overviewPaths(
      [{ ...nodes[0], position: { x: -50, y: 60 } }],
      () => "one",
      200,
    ),
  ).toEqual([{ fill: "one", d: "M-50 60h240v200h-240Z" }]);
});
