// Attribution and source revision are recorded in /licenses/canvas-sources.md.
import {
  CANVAS_DRAG_GRID_SIZE,
  CANVAS_DRAG_THRESHOLD,
} from "../constants/canvas-drag.ts";
import {
  CanvasNodeType,
  type CanvasConnection,
  type CanvasNodeData,
  type Position,
} from "../types/canvas.ts";
import { canvasAlignment, hasCanvasAlignment } from "./canvas-alignment.ts";
import { canvasConnectionGeometry } from "./canvas-connection-geometry.ts";
import { canvasIncidentConnections } from "./canvas-connection-index.ts";
import type { CanvasLayout } from "./canvas-layout-index.ts";
import { findGroupDropTarget, nodeBounds } from "./canvas-node-geometry.ts";

type DragOptions = {
  container: HTMLElement;
  nodes: CanvasNodeData[];
  layout?: { readonly current: CanvasLayout };
  connections: CanvasConnection[];
  movedIds: Set<string>;
  start: Position;
  scale: number;
  snap: boolean;
  onPreview?: (positions: ReadonlyMap<string, Position>) => void;
  onDropTarget?: (id: string | null) => void;
};
type Guide = { axis: "x" | "y"; value: number };
type PreviewEdge = {
  paths: SVGPathElement[];
  from: CanvasNodeData;
  to: CanvasNodeData;
};

/** Merge only positions into the latest graph; never resurrect deleted nodes. */
export function applyCanvasDragPositions(
  nodes: CanvasNodeData[],
  positions: ReadonlyMap<string, Position>,
  layout?: CanvasLayout,
) {
  if (layout?.nodes === nodes) {
    const next = nodes.slice();
    for (const [id, position] of positions) {
      const i = layout.nodeOrder.get(id);
      if (i === undefined) continue;
      const node = nodes[i];
      if (node.position.x !== position.x || node.position.y !== position.y)
        next[i] = { ...node, position };
    }
    return next;
  }
  return nodes.map((node) => {
    const position = positions.get(node.id);
    return position &&
      (node.position.x !== position.x || node.position.y !== position.y)
      ? { ...node, position }
      : node;
  });
}

/** One gesture owns transient DOM writes. Business state changes only on finish. */
export class CanvasNodeDragSession {
  readonly initialPositions: Map<string, Position>;
  readonly movedIds: Set<string>;
  hasMoved = false;
  private active = true;
  private pointer: Position;
  private scale: number;
  private snap: boolean;
  private frame: number | null = null;
  private moving: CanvasNodeData[] = [];
  private groups: CanvasNodeData[] = [];
  private elements = new Map<string, HTMLElement>();
  private edges: PreviewEdge[] = [];
  private graphNodes: CanvasNodeData[];
  private alignedNodes?: CanvasNodeData[];
  private alignment?: ReturnType<typeof canvasAlignment>;
  private guideLayer: SVGElement | null = null;
  private selection: SVGElement | null = null;
  private dropTarget: string | null = null;

  constructor(private options: DragOptions) {
    this.pointer = options.start;
    this.graphNodes = options.nodes;
    this.scale = options.scale;
    this.snap = options.snap;
    this.movedIds = new Set(options.movedIds);
    this.captureGraph(options.nodes, options.connections);
    this.initialPositions = new Map(
      this.moving.map((node) => [node.id, { ...node.position }]),
    );
  }

  refresh(nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    if (!this.active) return;
    this.captureGraph(nodes, connections);
    if (this.hasMoved) this.paint();
  }

  // Clicks, unsnapped drags and the final React handoff need no alignment index.
  private prepareAlignment() {
    if (!this.alignment || this.alignedNodes !== this.graphNodes) {
      this.alignment = canvasAlignment(
        this.graphNodes,
        this.movedIds,
        this.options.layout?.current,
      );
      this.alignedNodes = this.graphNodes;
    }
    return this.alignment;
  }

  private captureGraph(
    nodes: CanvasNodeData[],
    connections: CanvasConnection[],
  ) {
    this.graphNodes = nodes;
    // A remote replacement or another rapid press can precede React's
    // layout effect. Only use slots bound to this exact immutable array.
    const current = this.options.layout?.current;
    const layout = current?.nodes === nodes ? current : undefined;
    this.moving = layout
      ? layout.select(this.movedIds)
      : nodes.filter((node) => this.movedIds.has(node.id));
    this.groups = (layout?.groups ?? nodes).filter(
      (node) =>
        node.type === CanvasNodeType.Group && !this.movedIds.has(node.id),
    );
    const { container } = this.options;
    this.elements = new Map(
      [...container.querySelectorAll<HTMLElement>("[data-node-id]")]
        .filter((el) => this.movedIds.has(el.dataset.nodeId ?? ""))
        .map((el) => [el.dataset.nodeId!, el]),
    );
    // Only mounted connectors can need DOM writes. Avoid a second full
    // node map on pointer capture, React handoff and selection changes.
    const edgeElements = new Map(
      [...container.querySelectorAll<SVGGElement>("[data-canvas-edge-id]")].map(
        (el) => [el.dataset.canvasEdgeId, el],
      ),
    );
    const incident = edgeElements.size
      ? canvasIncidentConnections(connections, this.movedIds).filter((edge) =>
          edgeElements.has(edge.id),
        )
      : [];
    const endsById = new Map<string, CanvasNodeData>();
    if (!layout && incident.length) {
      const ends = new Set(
        incident.flatMap((edge) => [edge.fromNodeId, edge.toNodeId]),
      );
      for (const node of nodes) {
        if (ends.has(node.id)) endsById.set(node.id, node);
        if (endsById.size === ends.size) break;
      }
    }
    const nodeById = layout?.nodeById ?? endsById;
    this.edges = incident.flatMap((connection) => {
      const el = edgeElements.get(connection.id);
      const from = nodeById.get(connection.fromNodeId);
      const to = nodeById.get(connection.toNodeId);
      return el && from && to
        ? [
            {
              paths: [...el.querySelectorAll<SVGPathElement>("path")],
              from,
              to,
            },
          ]
        : [];
    });
    this.guideLayer = container.querySelector<SVGElement>(
      "[data-canvas-drag-guides]",
    );
    this.selection =
      container.parentElement?.querySelector<SVGElement>(
        "[data-canvas-drag-selection]",
      ) ?? null;
  }

  move(pointer: Position, scale = this.scale, snap = this.snap) {
    if (!this.active) return;
    const moving = this.hasMoved;
    this.updatePointer(pointer, scale, snap);
    if (!this.hasMoved || this.frame !== null) return;
    // The first pointer event may arrive just after an animation callback.
    // Start following it immediately, then coalesce further moves per frame.
    // Defer a cold alignment build and multi-selection work to the frame.
    const layout = this.options.layout?.current;
    if (
      !moving &&
      this.moving.length === 1 &&
      (!this.snap ||
        (layout?.nodes === this.graphNodes && hasCanvasAlignment(layout)))
    ) {
      this.paint();
      return;
    }
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      if (this.active) this.paint();
    });
  }

  finish(pointer?: Position, scale = this.scale, snap = this.snap) {
    if (!this.active) return null;
    if (pointer) this.updatePointer(pointer, scale, snap);
    this.clearFrame();
    const positions = this.hasMoved ? this.paint() : null;
    this.clearDecorations();
    this.active = false;
    return positions;
  }

  /** Run after React commits, including unchanged props after group correction. */
  settle(nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    if (this.active) return;
    this.captureGraph(nodes, connections);
    this.restoreGraph();
  }

  cancel() {
    if (!this.active) return;
    this.clearFrame();
    this.restoreGraph();
    this.clearDecorations();
    this.active = false;
  }

  private restoreGraph() {
    for (const node of this.moving) {
      const el = this.elements.get(node.id);
      if (el)
        el.style.transform = `translate(${node.position.x}px, ${node.position.y}px)`;
    }
    this.paintEdges(new Map());
  }

  private updatePointer(pointer: Position, scale: number, snap: boolean) {
    this.pointer = pointer;
    this.scale = scale;
    this.snap = snap;
    if (
      Math.abs(pointer.x - this.options.start.x) > CANVAS_DRAG_THRESHOLD ||
      Math.abs(pointer.y - this.options.start.y) > CANVAS_DRAG_THRESHOLD
    )
      this.hasMoved = true;
  }

  private positions() {
    let dx = (this.pointer.x - this.options.start.x) / this.scale;
    let dy = (this.pointer.y - this.options.start.y) / this.scale;
    const anchor = this.initialPositions.values().next().value;
    if (this.snap && anchor) {
      dx =
        Math.round((anchor.x + dx) / CANVAS_DRAG_GRID_SIZE) *
          CANVAS_DRAG_GRID_SIZE -
        anchor.x;
      dy =
        Math.round((anchor.y + dy) / CANVAS_DRAG_GRID_SIZE) *
          CANVAS_DRAG_GRID_SIZE -
        anchor.y;
    }
    const guides: Guide[] = [];
    if (this.snap && this.moving.length) {
      const alignment = this.prepareAlignment();
      const bounds = nodeBounds(
        this.moving.map((node) => {
          const initial = this.initialPositions.get(node.id)!;
          return {
            ...node,
            position: { x: initial.x + dx, y: initial.y + dy },
          };
        }),
      );
      const x = alignment.x.closest([
        bounds.left,
        bounds.right,
        (bounds.left + bounds.right) / 2,
      ]);
      const y = alignment.y.closest([
        bounds.top,
        bounds.bottom,
        (bounds.top + bounds.bottom) / 2,
      ]);
      if (x) {
        dx += x.offset;
        guides.push({ axis: "x", value: x.value });
      }
      if (y) {
        dy += y.offset;
        guides.push({ axis: "y", value: y.value });
      }
    }
    const positions = new Map(
      this.moving.map((node): [string, Position] => {
        const initial = this.initialPositions.get(node.id)!;
        return [node.id, { x: initial.x + dx, y: initial.y + dy }];
      }),
    );
    return { positions, guides, delta: { x: dx, y: dy } };
  }

  private paint() {
    const { positions, guides, delta } = this.positions();
    for (const [id, position] of positions) {
      const el = this.elements.get(id);
      if (el)
        el.style.transform = `translate(${position.x}px, ${position.y}px)`;
    }
    this.options.onPreview?.(positions);
    this.paintEdges(positions);
    if (this.selection)
      this.selection.style.transform = `translate(${delta.x * this.scale}px, ${delta.y * this.scale}px)`;
    this.paintGuides(guides, positions);
    const target = this.groups.length
      ? (findGroupDropTarget(this.movedIds, [
          ...this.groups,
          ...applyCanvasDragPositions(this.moving, positions),
        ])?.id ?? null)
      : null;
    if (target !== this.dropTarget) {
      this.dropTarget = target;
      this.options.onDropTarget?.(target);
    }
    return positions;
  }

  private paintEdges(positions: ReadonlyMap<string, Position>) {
    for (const { from, to, paths } of this.edges) {
      const start = positions.get(from.id) ?? from.position;
      const end = positions.get(to.id) ?? to.position;
      const { path } = canvasConnectionGeometry(
        { x: start.x + from.width, y: start.y + from.height / 2 },
        { x: end.x, y: end.y + to.height / 2 },
      );
      for (const el of paths) el.setAttribute("d", path);
    }
  }

  private paintGuides(
    guides: Guide[],
    positions: ReadonlyMap<string, Position>,
  ) {
    const layer = this.guideLayer;
    if (!layer) return;
    const alignment = this.alignment;
    if (!guides.length || !alignment) {
      if (layer.firstChild) layer.replaceChildren();
      return;
    }
    const bounds = nodeBounds(applyCanvasDragPositions(this.moving, positions));
    layer.replaceChildren(
      ...guides.map(({ axis, value }) => {
        const line = layer.ownerDocument.createElementNS(
          "http://www.w3.org/2000/svg",
          "line",
        );
        const coords =
          axis === "x"
            ? [
                value,
                Math.min(bounds.top, alignment.y.min),
                value,
                Math.max(bounds.bottom, alignment.y.max),
              ]
            : [
                Math.min(bounds.left, alignment.x.min),
                value,
                Math.max(bounds.right, alignment.x.max),
                value,
              ];
        ["x1", "y1", "x2", "y2"].forEach((name, index) =>
          line.setAttribute(name, String(coords[index])),
        );
        line.setAttribute("stroke", "currentColor");
        line.setAttribute("stroke-width", "1");
        line.setAttribute("vector-effect", "non-scaling-stroke");
        return line;
      }),
    );
  }

  private clearFrame() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  private clearDecorations() {
    this.guideLayer?.replaceChildren();
    if (this.selection) this.selection.style.transform = "";
    if (this.dropTarget !== null) this.options.onDropTarget?.(null);
    this.dropTarget = null;
  }
}
