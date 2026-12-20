import {
  canvasFrame,
  fitCanvasNodes,
} from "@/components/canvas-editor/lib/canvas-viewport.ts";
import { layoutCanvasSelection } from "@/components/canvas-editor/lib/canvas-selection-layout.ts";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";

import { expect, it } from "@jest/globals";

const node = (id: string, width: number, height: number): CanvasNodeData => ({
  id,
  type: "image",
  title: id,
  position: { x: 100, y: 100 },
  width,
  height,
});
it("宫格保持文档次序和最大格尺寸，整批避开未选节点并保留其原坐标", () => {
  const nodes = [
    node("a", 320, 200),
    node("b", 500, 300),
    node("c", 240, 180),
    node("d", 500, 500),
  ];
  const next = layoutCanvasSelection(nodes, new Set(["c", "a", "b"]), "grid");
  expect(next.map((n) => n.position)).toEqual([
    { x: 660, y: 100 },
    { x: 1208, y: 100 },
    { x: 660, y: 448 },
    { x: 100, y: 100 },
  ]);
  expect(next[3]).toBe(nodes[3]);
  expect(nodes[1].position).toEqual({ x: 100, y: 100 });
});
it("智能布局不重叠，选择组时同步移动其成员而不改成员相对坐标", () => {
  const group = { ...node("g", 600, 400), type: "group" };
  const child = {
    ...node("child", 200, 160),
    position: { x: 124, y: 152 },
    metadata: { groupId: "g" },
  };
  const nodes = [node("a", 320, 200), group, child, node("b", 240, 180)];
  const next = layoutCanvasSelection(
    nodes,
    new Set(["a", "g", "b", "child"]),
    "smart",
  );
  expect(next[2].position.x - next[1].position.x).toBe(24);
  expect(next[2].position.y - next[1].position.y).toBe(52);
  const roots = next.filter((n) => n.id !== "child");
  for (let i = 0; i < roots.length; i++)
    for (let j = i + 1; j < roots.length; j++) {
      const a = roots[i],
        b = roots[j];
      expect(
        a.position.x + a.width <= b.position.x ||
          b.position.x + b.width <= a.position.x ||
          a.position.y + a.height <= b.position.y ||
          b.position.y + b.height <= a.position.y,
      ).toBe(true);
    }
});

const edge = (fromNodeId: string, toNodeId: string) => ({
  id: fromNodeId + toNodeId,
  fromNodeId,
  toNodeId,
});

it("智能布局按依赖分列，同列按文档顺序，重复连线不增加入度", () => {
  const nodes = [
    node("d", 240, 150),
    node("c", 120, 170),
    node("b", 240, 260),
    node("a", 320, 320),
    node("note", 280, 100),
  ];
  const selected = new Set(nodes.map((n) => n.id));
  const edges = [
    edge("a", "b"),
    edge("a", "c"),
    edge("c", "d"),
    edge("a", "b"),
    edge("b", "d"),
  ];
  const next = layoutCanvasSelection(nodes, selected, "smart", edges);
  expect(next.map((n) => n.position)).toEqual([
    { x: 860, y: 100 },
    { x: 520, y: 100 },
    { x: 520, y: 330 },
    { x: 100, y: 100 },
    { x: 100, y: 650 },
  ]);
  expect(layoutCanvasSelection(next, selected, "smart", edges)).toBe(next);
  expect(nodes.every((n) => n.position.x === 100 && n.position.y === 100)).toBe(
    true,
  );
});

it("通过组内成员相连时以组为单位排布，有环的历史关系也不丢节点", () => {
  const group = { ...node("g", 560, 460), type: "group" };
  const child = {
    ...node("item", 96, 96),
    position: { x: 140, y: 142 },
    metadata: { groupId: "g" },
  };
  const nodes = [node("d", 150, 120), group, child, node("a", 280, 240)];
  const selected = new Set(["g", "d", "a"]);
  const next = layoutCanvasSelection(nodes, selected, "smart", [
    edge("item", "d"),
    edge("a", "item"),
  ]);
  expect(next[1].position.x).toBe(480);
  expect(next[2].position).toEqual({ x: 520, y: 142 });
  expect(next[0].position.x).toBe(1140);
  const cyclic = layoutCanvasSelection(nodes, selected, "smart", [
    edge("item", "d"),
    edge("d", "item"),
  ]);
  expect(cyclic).toHaveLength(4);
  expect(cyclic[0].position).not.toEqual(cyclic[1].position);
});

function multiBranch() {
  const nodes = [node("initial", 320, 320)];
  const edges = [];
  for (const prefix of ["free", "left", "right"]) {
    nodes.push(
      node(prefix + "a", 320, 320),
      node(prefix + "b", 320, 390),
      node(prefix + "c", 472, 320),
      node(prefix + "d", 320, 320),
    );
    if (prefix === "free") continue;
    edges.push(
      edge(prefix + "a", prefix + "b"),
      edge(prefix + "a", prefix + "c"),
      edge(prefix + "b", prefix + "d"),
      edge(prefix + "c", prefix + "d"),
    );
  }
  return { nodes, edges, selected: new Set(nodes.map((n) => n.id)) };
}

it.each(["smart", "grid"] as const)(
  "在当前可用区域整理 %s 后，固定高度的标题留在上一排卡片之外",
  (mode) => {
    const { nodes, edges, selected } = multiBranch();
    for (const size of [
      { width: 1869, height: 929 },
      { width: 1024, height: 720 },
      { width: 1440, height: 900 },
    ]) {
      const frame = canvasFrame(size, true);
      const next = layoutCanvasSelection(nodes, selected, mode, edges, frame);
      const { k, x, y } = fitCanvasNodes(next, size, true);
      expect(layoutCanvasSelection(next, selected, mode, edges, frame)).toBe(
        next,
      );
      for (const a of next) {
        expect(x + a.position.x * k).toBeGreaterThanOrEqual(
          frame.leftInset - 0.001,
        );
        expect(y + a.position.y * k).toBeGreaterThanOrEqual(
          frame.topInset - 0.001,
        );
        for (const b of next) {
          if (
            a.id === b.id ||
            b.position.x >= a.position.x + a.width ||
            a.position.x >= b.position.x + b.width ||
            b.position.y < a.position.y
          )
            continue;
          expect(
            (b.position.y - a.position.y - a.height) * k,
          ).toBeGreaterThanOrEqual(32);
        }
      }
      if (size.width === 1869 && mode === "smart") {
        const pos = (id: string) => next.find((n) => n.id === id)!.position;
        expect(k).toBeGreaterThanOrEqual(0.6);
        expect(pos("righta").x).toBeGreaterThan(pos("leftd").x);
        expect(pos("righta").y).toBe(pos("lefta").y);
      }
    }
  },
);

it("只整理同层选择，避开同组内未选的兄弟节点", () => {
  const group = { ...node("group", 1800, 1000), type: "group" };
  const groupItem = (id: string) => ({
    ...node(id, 320, 320),
    metadata: { groupId: group.id },
  });
  const nodes = [
    group,
    groupItem("one"),
    groupItem("two"),
    groupItem("fixed"),
    node("outside", 320, 320),
  ];
  const next = layoutCanvasSelection(nodes, new Set(["one", "two"]), "grid");
  expect(next[0]).toBe(group);
  expect(next[3]).toBe(nodes[3]);
  expect(next[1].position.x).toBeGreaterThanOrEqual(
    next[3].position.x + 320 + 60,
  );
  expect(
    layoutCanvasSelection(nodes, new Set(["one", "outside"]), "smart"),
  ).toBe(nodes);
});
