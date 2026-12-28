import { expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react";
import {
  canReuseCanvasWindow,
  openingViewport,
  canvasDetail,
  retainAdjacentShots,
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
it("分轴更新可见区域，缩放或逼近预渲染边界时不复用旧窗口", () => {
  const reuse = (x: number, y: number, k = 0.5, padding = 280, count = 120) =>
    canReuseCanvasWindow(
      { ...normal, k: 0.5 },
      { x, y, k },
      stage,
      padding,
      count,
    );
  expect(reuse(71, 39)).toBe(true);
  expect(reuse(-72, 0)).toBe(false);
  expect(reuse(0, 40)).toBe(false);
  expect(reuse(0, 0, 0.51)).toBe(false);
  expect(reuse(0, -30, 0.5, 80)).toBe(false);
  expect(reuse(80, 50, 0.5, 280, 1)).toBe(true);
  expect(reuse(105, 0, 0.5, 280, 1)).toBe(false);
});

const shot = (id: string, x: number): CanvasNodeData => ({
  ...nodes[0],
  id,
  position: { x, y: 70 },
  documentData: {
    ...nodes[0],
    id,
    position: { x, y: 70 },
    nodeTypeVersion: 1,
    zIndex: 0,
    parameters: {
      values: {
        storyboard: {
          version: 1,
          board: "20000000-0000-4000-8000-000000000000",
          position: 1,
          count: 1,
        },
      },
    },
  },
});
it("快速折返只复用附近仍在文档中的分镜，不挤掉当前节点或突破详细视图上限", () => {
  const visible = new Map(nodes.slice(0, 159).map((n) => [n.id, n]));
  const adjacent = shot("near", -320);
  const others = [nodes[400], shot("far", -4600), adjacent, shot("over", -500)];
  const byID = new Map(others.map((n) => [n.id, n]));
  const ids = ["removed", ...byID.keys()];
  const bounds = { left: 0, top: 0, right: 1440, bottom: 800 };
  retainAdjacentShots(visible, ids, byID, bounds, 0.05);
  expect(visible.size).toBe(159);
  retainAdjacentShots(visible, ids, byID, bounds, 1);
  expect(visible.size).toBe(160);
  expect(visible.get("near")).toBe(adjacent);
  expect(visible.get("n0")).toBe(nodes[0]);
});
it("第 161 个分镜进入时只切换超出额度的缩略图，保留编辑和大节点", () => {
  const shots = Array.from({ length: 161 }, (_, i) => ({
    ...shot("shot-" + i, i * 186),
    width: 166,
    height: 128,
  }));
  const none = new Set<string>();
  const before = canvasDetail(shots.slice(0, 160), 0.5, none, none);
  const after = canvasDetail(shots, 0.5, none, none);
  expect(after.details).toEqual(before.details);
  expect(after.overview).toEqual([shots[160]]);
  const editing = canvasDetail(
    [...shots, nodes[0]],
    0.5,
    none,
    new Set([shots[160].id]),
  );
  expect(editing.details).toHaveLength(160);
  expect(editing.details.slice(-2)).toEqual([shots[160], nodes[0]]);
  expect(editing.overview).toEqual(shots.slice(158, 160));
  expect(canvasDetail(shots, 0.1, none, none).details).toHaveLength(0);
});
it("斜向折返优先保留仍在窗口的分镜，再显示新进入屏幕的分镜，顺序跟随文档", () => {
  const compact = (id: string, x: number) => ({
    ...shot(id, x),
    width: 166,
    height: 128,
  });
  const margin = compact("margin", -240);
  const entering = compact("entering", 200);
  const previous = Array.from({ length: 159 }, (_, i) =>
    compact("previous-" + i, 400),
  );
  const ids = ["deleted", ...previous.map((node) => node.id)];
  const none = new Set<string>();
  const screen = { left: 0, top: 0, right: 1440, bottom: 800 };
  const next = canvasDetail(
    [margin, entering, ...previous],
    0.5,
    none,
    none,
    ids,
    screen,
  );
  expect(next.details).toEqual([entering, ...previous]);
  expect(next.overview).toEqual([margin]);
  const pinned = canvasDetail(
    [margin, entering, ...previous],
    0.5,
    new Set([margin.id]),
    none,
    ids,
    screen,
  );
  expect(pinned.details).toEqual([margin, ...previous]);
  expect(pinned.overview).toEqual([entering]);
});
it("可读节点超过上限时仍为文档末尾正在编辑的节点保留位置", () => {
  const rows = nodes.slice(0, 190);
  const editing = rows[189];
  const result = canvasDetail(rows, 1, new Set(), new Set([editing.id]));
  expect(result.details).toEqual([...rows.slice(0, 159), editing]);
  expect(result.overview).toEqual(rows.slice(159, 189));
});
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
