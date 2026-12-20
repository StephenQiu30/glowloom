import {
  CanvasNodeDragSession,
  applyCanvasDragPositions,
} from "@/components/canvas-editor/lib/canvas-node-drag.ts";
import { canvasConnectionGeometry } from "@/components/canvas-editor/lib/canvas-connection-geometry.ts";
import { canvasWheelViewport } from "@/components/canvas-editor/lib/canvas-wheel.ts";
import { canvasPoint } from "@/components/canvas-editor/lib/canvas-viewport.ts";
import { createCanvasLayoutSelector } from "@/components/canvas-editor/lib/canvas-layout-index.ts";
import { canvasAlignment } from "@/components/canvas-editor/lib/canvas-alignment.ts";
import {
  canvasIncidentConnections,
  createVisibleConnectionSelector,
} from "@/components/canvas-editor/lib/canvas-connection-index.ts";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";

import { afterEach, expect, it, jest } from "@jest/globals";

afterEach(() => {
  jest.useRealTimers();
  document.body.replaceChildren();
});
const node = (id: string, x: number, y: number): CanvasNodeData => ({
  id,
  type: "text",
  title: id,
  position: { x, y },
  width: 120,
  height: 100,
});
it("增量索引保留老视口快照，跟随跨格拖动、尺寸变化和图层重排", () => {
  const layout = createCanvasLayoutSelector();
  const a = node("a", 0, 0),
    b = node("b", 3000, 0);
  const viewport = { left: 0, right: 200, top: 0, bottom: 200 };
  const before = layout([a, b]);
  const moved = layout([node("a", -3000, 0), node("b", 0, 0)]);
  expect(moved.displayNames).toBe(before.displayNames);
  expect(moved.nodeOrder).toBe(before.nodeOrder);
  expect(moved.nodeById.get("b")?.position.x).toBe(0);
  expect(before.nodeById.get("b")).toBe(b);
  expect(new Map(moved.nodeById).get("a")?.position.x).toBe(-3000);
  expect([...before.nodeById.values()]).toEqual([a, b]);
  expect([...moved.nodeById.keys()]).toEqual(["a", "b"]);
  expect(moved.nodeById.has("other")).toBe(false);
  expect(moved.groupChildCountById).toBe(before.groupChildCountById);
  expect(moved.query(viewport).map((n) => n.id)).toEqual(["b"]);
  expect(before.query(viewport)).toEqual([a]);
  const wider = { ...node("a", -3000, 0), width: 3100 };
  expect(
    layout([wider, node("b", 0, 0)])
      .query(viewport)
      .map((n) => n.id),
  ).toEqual(["a", "b"]);
  const reordered = layout([node("b", 0, 0), { ...wider, title: "改名" }]);
  expect(reordered.query(viewport).map((n) => n.id)).toEqual(["b", "a"]);
  expect(reordered.displayNames.get("a")).toBe("改名");
  expect(
    layout([{ ...b, metadata: { groupId: "a" } }, a]).groupChildCountById.get(
      "a",
    ),
  ).toBe(1);
  expect(layout([a]).query(viewport)).toEqual([a]);
});

it("只重算受影响的连线，包含端点都在视口外、松手回退、缩放和拖动中的路径", () => {
  const select = createCanvasLayoutSelector();
  const visible = createVisibleConnectionSelector();
  const view = { left: 0, right: 200, top: 0, bottom: 200 };
  const nodes = [node("a", -600, 0), node("b", 3000, 0), node("c", 5000, 0)];
  const edges = [
    { id: "ab", fromNodeId: "a", toNodeId: "b" },
    { id: "bc", fromNodeId: "b", toNodeId: "c" },
    { id: "gone", fromNodeId: "a", toNodeId: "deleted" },
  ];
  const before = select(nodes);
  const moved = select([node("a", 2600, 0), node("b", 10, 0), nodes[2]]);
  const ids = (rows: ReturnType<typeof visible>) =>
    rows.map(({ connection }) => connection.id);
  expect(ids(visible(edges, moved, view))).toEqual(["ab", "bc"]);
  expect(ids(visible(edges, before, view))).toEqual(["ab"]);
  expect(ids(visible(edges, before, view, new Set(["c"])))).toEqual([
    "ab",
    "bc",
  ]);
  expect(ids(visible(edges, before, view, null, node("b", 50, 0)))).toEqual([
    "ab",
    "bc",
  ]);
  const outside = select([node("a", 2400, 0), nodes[1], nodes[2]]);
  expect(visible(edges, outside, view)).toEqual([]);
  expect(ids(visible(edges, outside, { ...view, right: 5500 }))).toEqual([
    "ab",
    "bc",
  ]);
  expect(ids(visible([...edges].reverse(), moved, view))).toEqual(["bc", "ab"]);
  expect(canvasIncidentConnections(edges, ["b", "a"])).toEqual(edges);
  expect(ids(visible(edges, before, view))).toEqual(["ab"]);
  const stack = {
    ...node("stack", 0, 0),
    type: "group" as const,
    serviceData: {
      config: {
        container: {
          version: 1,
          kind: "stack" as const,
          background: "none" as const,
        },
      },
    },
  };
  const hidden = select([
    stack,
    { ...nodes[0], metadata: { groupId: stack.id } },
    ...nodes.slice(1),
  ]);
  expect(visible(edges, hidden, view, new Set(["a"]))).toEqual([]);
});

it("视口不变时不读无关连线，旧节点快照和连线顺序保持独立", () => {
  const select = createCanvasLayoutSelector();
  const visible = createVisibleConnectionSelector();
  const view = { left: 0, right: 200, top: 0, bottom: 200 };
  const nodes = Array.from({ length: 400 }, (_, i) =>
    node(String(i), i * 400, 0),
  );
  const edges = nodes
    .slice(1)
    .map(({ id }, i) => ({ id, fromNodeId: String(i), toNodeId: id }));
  const read = jest.spyOn(
    Object.defineProperty(edges.at(-1)!, "toNodeId", { get: () => "399" }),
    "toNodeId",
    "get",
  );
  const before = visible(edges, select(nodes), view);
  expect(read).toHaveBeenCalled();
  read.mockClear();
  const moved = [node("0", 30, 0), ...nodes.slice(1)];
  const next = visible(edges, select(moved), view, new Set(["0"]));
  expect(next[0].from).toBe(moved[0]);
  expect(before[0].from).toBe(nodes[0]);
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
});

it("按画布顺序拖动，重排与删除后不沿用原节点的索引", () => {
  const select = createCanvasLayoutSelector();
  const nodes = [node("a", 0, 0), node("b", 80, 0), node("c", 200, 0)];
  const layout = select(nodes);
  const ids = new Set(["b", "gone", "a"]);
  expect(layout.select(ids)).toEqual(nodes.slice(0, 2));
  const session = new CanvasNodeDragSession({
    container: mount(nodes),
    nodes,
    layout: { current: layout },
    connections: [],
    movedIds: ids,
    start: { x: 0, y: 0 },
    scale: 1,
    snap: false,
  });
  const positions = session.finish({ x: 310, y: -80 })!;
  const moved = applyCanvasDragPositions(nodes, positions, layout);
  expect(moved[0].position).toEqual({ x: 310, y: -80 });
  expect(moved[1].position).toEqual({ x: 390, y: -80 });
  expect(moved[2]).toBe(nodes[2]);
  expect(nodes[0].position).toEqual({ x: 0, y: 0 });
  const peer = [nodes[2], { ...nodes[0], title: "远端" }];
  const merged = applyCanvasDragPositions(peer, positions, layout);
  expect(merged).toEqual([nodes[2], { ...moved[0], title: "远端" }]);
  const group = { ...node("g", 0, 0), type: "group" as const };
  expect(select([...merged, group]).groups).toEqual([group]);
  const next = { ...group, position: { x: 800, y: -600 } };
  expect(select([...merged, next]).groups[0]).toBe(next);
});

it("多轮位移跨索引重建后与全量几何查询一致", () => {
  const layout = createCanvasLayoutSelector();
  let nodes = Array.from({ length: 400 }, (_, i) =>
    node(String(i), i * 120, 0),
  );
  const viewport = { left: 0, right: 600, top: 0, bottom: 200 };
  for (let i = 0; i < 20; i++) {
    nodes = nodes.map((row, j) =>
      Math.floor(j / 20) === i ? node(row.id, j % 2 ? -100 : 600, 0) : row,
    );
    expect(layout(nodes).query(viewport)).toEqual(
      nodes.filter((n) => n.position.x < 600 && n.position.x + n.width > 0),
    );
  }
});

function mount(nodes: CanvasNodeData[]) {
  const container = document.createElement("div");
  for (const n of nodes) {
    const el = document.createElement("div");
    el.dataset.nodeId = n.id;
    el.style.transform = `translate(${n.position.x}px, ${n.position.y}px)`;
    container.append(el);
  }
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.dataset.canvasDragGuides = "";
  container.append(svg);
  document.body.append(container);
  return container;
}
it("单节点越过门槛即跟手，后续移动合帧，松手清除待绘制坐标", () => {
  jest.useFakeTimers();
  const nodes = [node("a", 10, 20)];
  const container = mount(nodes);
  const el = container.querySelector<HTMLElement>("[data-node-id]")!;
  const preview = jest.fn();
  const session = new CanvasNodeDragSession({
    container,
    nodes,
    connections: [],
    movedIds: new Set(["a"]),
    start: { x: 40, y: 60 },
    scale: 2,
    snap: false,
    onPreview: preview,
  });
  session.move({ x: 42, y: 60 });
  expect(preview).not.toHaveBeenCalled();
  session.move({ x: 60, y: 84 });
  expect(el.style.transform).toBe("translate(20px, 32px)");
  session.move({ x: 100, y: 110 });
  session.move({ x: 120, y: 80 });
  expect(preview).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(20);
  expect(el.style.transform).toBe("translate(50px, 30px)");
  session.move({ x: 140, y: 130 });
  expect(session.finish({ x: 220, y: 160 })?.get("a")).toEqual({
    x: 100,
    y: 70,
  });
  jest.advanceTimersByTime(20);
  expect(el.style.transform).toBe("translate(100px, 70px)");
  expect(preview).toHaveBeenCalledTimes(3);
  expect(nodes[0].position).toEqual({ x: 10, y: 20 });
});

it.each([0.5, 1, 2])(
  "%s倍下12单位吸附与组成员保持同一位移，取消清除迟到帧",
  (scale) => {
    jest.useFakeTimers();
    const nodes = [
      node("a", 0, 0),
      { ...node("b", 24, 52), metadata: { groupId: "a" } },
    ];
    const container = mount(nodes);
    const session = new CanvasNodeDragSession({
      container,
      nodes,
      connections: [],
      movedIds: new Set(["a", "b"]),
      start: { x: 0, y: 0 },
      scale,
      snap: true,
    });
    session.move({ x: 19 * scale, y: 19 * scale });
    jest.advanceTimersByTime(20);
    expect(
      container.querySelector<HTMLElement>('[data-node-id="b"]')?.style
        .transform,
    ).toBe("translate(48px, 76px)");
    expect(nodes[0].position).toEqual({ x: 0, y: 0 });
    session.cancel();
    jest.advanceTimersByTime(20);
    expect(
      container.querySelector<HTMLElement>('[data-node-id="b"]')?.style
        .transform,
    ).toBe("translate(24px, 52px)");
    expect(session.finish()).toBeNull();
  },
);
it("松手消费最后坐标，近距离对齐，位置合并保留最新正文且不复活删除节点", () => {
  jest.useFakeTimers();
  const nodes = [node("a", 0, 0), node("b", 145, 300)];
  const container = mount(nodes);
  const session = new CanvasNodeDragSession({
    container,
    nodes,
    connections: [],
    movedIds: new Set(["a"]),
    start: { x: 0, y: 0 },
    scale: 1,
    snap: true,
  });
  const positions = session.finish({ x: 19, y: 0 })!;
  expect(positions.get("a")).toEqual({ x: 25, y: 0 });
  const latest = [{ ...nodes[0], metadata: { content: "远端最新正文" } }];
  const merged = applyCanvasDragPositions(latest, positions);
  expect(merged[0].metadata?.content).toBe("远端最新正文");
  expect(applyCanvasDragPositions([], positions)).toEqual([]);
  session.settle(merged, []);
  expect(container.firstElementChild?.getAttribute("style")).toContain("25px");
});
it("吸附复用静止节点的坐标，换目标、同坐标及远端改尺寸仍按当前快照计算", () => {
  jest.useFakeTimers();
  const select = createCanvasLayoutSelector();
  const a = node("a", 0, 0);
  const b = node("b", 145, 300);
  const c = node("c", 145, 500);
  const readPosition = jest.fn(() => ({ x: -500, y: -800 }));
  const far = {
    ...node("far", 0, 0),
    get position() {
      return readPosition();
    },
  };
  const initial = select([a, b, c, far]);
  const layout = { current: initial };
  const container = mount([a, b, c]);
  const drag = (id: string) =>
    new CanvasNodeDragSession({
      container,
      layout,
      nodes: layout.current.nodes,
      connections: [],
      movedIds: new Set([id]),
      start: { x: 0, y: 0 },
      scale: 1,
      snap: true,
    });
  const end = { x: 24, y: 0 };
  expect(drag("a").finish(end)?.get("a")?.x).toBe(25);
  readPosition.mockClear();
  // Although b and c both contributed 145, moving b leaves c's guide usable.
  layout.current = select([a, node("b", 800, 300), c, far]);
  const active = drag("a");
  const el = container.querySelector<HTMLElement>('[data-node-id="a"]')!;
  el.style.transform = "translate(0px, 0px)";
  active.move(end);
  expect(el.style.transform).toBe("translate(25px, 0px)");
  layout.current = select([
    a,
    { ...b, position: { x: -54, y: 300 }, width: 80 },
    node("c", 500, 500),
    far,
  ]);
  active.refresh(layout.current.nodes, []);
  expect(active.finish(end)?.get("a")?.x).toBe(26);
  expect(drag("b").finish({ x: 54, y: 0 })?.get("b")?.x).toBe(0);
  layout.current = initial;
  expect(drag("a").finish(end)?.get("a")?.x).toBe(25);
  expect(readPosition).not.toHaveBeenCalled();
});

it("吸附与独立全量搜索一致，包括相同坐标、等距、全部选中、回看旧快照及索引重建", () => {
  const select = createCanvasLayoutSelector();
  const nodes = Array.from({ length: 160 }, (_, i) => ({
    ...node(String(i), (i % 20) * 25 - 100, Math.floor(i / 20) * 41),
    width: i % 2 === 0 ? 123 : 120,
  }));
  const before = select(nodes);
  const after = select(
    nodes.map((n, i) =>
      i % 5 ? n : { ...n, height: 105, position: { x: -122, y: i + 25 } },
    ),
  );
  const rebuilt = select(nodes.map((n) => ({ ...n, width: 84 })));
  expect(before.nodeOrder).toBe(after.nodeOrder);
  expect(before.nodeOrder).not.toBe(rebuilt.nodeOrder);
  const all = new Set(before.nodeOrder.keys());
  for (const layout of [after, before, rebuilt, after]) {
    for (const moving of [new Set(["1"]), new Set(["0", "15", "58"]), all]) {
      const index = canvasAlignment(layout.nodes, moving, layout);
      const stationary = layout.nodes.filter((n) => !moving.has(n.id));
      for (const key of ["x", "y"] as const) {
        const values = stationary
          .flatMap((n) => {
            const start = n.position[key],
              size = key === "x" ? n.width : n.height;
            return [start, start + size / 2, start + size];
          })
          .sort((a, b) => a - b);
        expect(index[key].min).toBe(values[0] ?? Infinity);
        expect(index[key].max).toBe(values.at(-1) ?? -Infinity);
        for (let p = -150; p <= 500; p += 9.5) {
          const points = [p, p + 120, p + 60];
          let distance = 8;
          let expected;
          for (const point of points) {
            for (const value of values) {
              if (Math.abs(value - point) < distance) {
                expected = { value, offset: value - point };
                distance = Math.abs(expected.offset);
              }
            }
          }
          expect(index[key].closest(points)).toEqual(expected);
        }
      }
    }
  }
});

it("反向连线与拖动预览使用同一曲线，取消恢复命中线及可见线", () => {
  jest.useFakeTimers();
  const nodes = [node("a", 300, 0), node("b", 0, 0)];
  const container = mount(nodes);
  const svg = container.querySelector("svg")!;
  const edge = document.createElementNS(svg.namespaceURI, "g");
  edge.setAttribute("data-canvas-edge-id", "edge");
  for (let i = 0; i < 2; i++)
    edge.append(document.createElementNS(svg.namespaceURI, "path"));
  svg.append(edge);
  const initial = canvasConnectionGeometry({ x: 420, y: 50 }, { x: 0, y: 50 });
  const session = new CanvasNodeDragSession({
    container,
    nodes,
    connections: [{ id: "edge", fromNodeId: "a", toNodeId: "b" }],
    movedIds: new Set(["a"]),
    start: { x: 0, y: 0 },
    scale: 1,
    snap: false,
  });
  session.move({ x: 40, y: 20 });
  jest.advanceTimersByTime(20);
  const next = canvasConnectionGeometry({ x: 460, y: 70 }, { x: 0, y: 50 });
  expect(
    [...edge.querySelectorAll("path")].map((p) => p.getAttribute("d")),
  ).toEqual([next.path, next.path]);
  session.cancel();
  expect(edge.querySelector("path")?.getAttribute("d")).toBe(initial.path);
});
it("滚轮单位归一化、捏合边界与光标锚点保持", () => {
  const view = { x: 140, y: -50, k: 1 },
    anchor = { x: 500, y: 300 };
  const base = {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
  };
  expect(
    canvasWheelViewport(
      view,
      { ...base, deltaY: 1, deltaMode: 2 },
      anchor,
      800,
    ),
  ).toEqual({ x: 140, y: -850, k: 1 });
  for (const deltaY of [-10000, -12, 100, 10000]) {
    const next = canvasWheelViewport(
      view,
      { ...base, ctrlKey: true, deltaY },
      anchor,
      800,
    );
    expect(next.k).toBeGreaterThanOrEqual(0.05);
    expect(next.k).toBeLessThanOrEqual(5);
    expect(canvasPoint(anchor, next).x).toBeCloseTo(
      canvasPoint(anchor, view).x,
    );
    expect(canvasPoint(anchor, next).y).toBeCloseTo(
      canvasPoint(anchor, view).y,
    );
  }
});
