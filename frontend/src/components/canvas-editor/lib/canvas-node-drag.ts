// Attribution and source revision are recorded in /licenses/canvas-sources.md.
import { CANVAS_DRAG_GRID_SIZE } from "../constants/canvas-drag.ts";
import {
  CanvasNodeType,
  type CanvasNodeData,
  type Position,
} from "../types/canvas.ts";
import { canvasAlignment, hasCanvasAlignment } from "./canvas-alignment.ts";
import type { CanvasLayout } from "./canvas-layout-index.ts";
import { CANVAS_DRAG_THRESHOLD, nodeBounds } from "@glowloom/canvas";
import { findGroupDropTarget } from "./canvas-node-geometry.ts";

export type DragOptions = {
  onEnd?: () => void;
  scene: {
    origin?(id: string): Position | undefined;
    preview(positions: ReadonlyMap<string, Position>): void;
    release(positions: ReadonlyMap<string, Position>): void;
  };
  container: HTMLElement;
  nodes: CanvasNodeData[];
  layout?: { readonly current: CanvasLayout };
  movedIds: Set<string>;
  start: Position;
  scale: number;
  snap: boolean;
  onPreview?: (positions: ReadonlyMap<string, Position>) => void;
  onDropTarget?: (id: string | null) => void;
};
type Guide = { axis: "x" | "y"; value: number };
/** Merge only positions into the latest graph; never resurrect deleted nodes. */
export function applyCanvasDragPositions(
  nodes: CanvasNodeData[],
  positions: ReadonlyMap<string, Position>,
  layout?: CanvasLayout,
) {
  let next: CanvasNodeData[] | undefined;
  const apply = (i: number, position: Position) => {
    const node = nodes[i];
    if (node.position.x === position.x && node.position.y === position.y)
      return;
    next ??= nodes.slice();
    next[i] = { ...node, position };
  };
  if (layout?.nodes === nodes) {
    for (const [id, position] of positions) {
      const i = layout.nodeOrder.get(id);
      if (i !== undefined) apply(i, position);
    }
  } else {
    nodes.forEach((node, i) => {
      const position = positions.get(node.id);
      if (position) apply(i, position);
    });
  }
  return next ?? nodes;
}

/** A gesture drives the SDK tool preview. Business state changes only on finish. */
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
    this.captureGraph(options.nodes);
    this.initialPositions = new Map(
      this.moving.map((node) => [
        node.id,
        options.scene.origin?.(node.id) ?? { ...node.position },
      ]),
    );
  }

  refresh(nodes: CanvasNodeData[]) {
    if (!this.active) return;
    this.captureGraph(nodes);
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

  private captureGraph(nodes: CanvasNodeData[]) {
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
    this.options.onEnd?.();
    return positions;
  }

  /** Run after React commits, including unchanged props after group correction. */
  settle(nodes: CanvasNodeData[]) {
    if (this.active) return;
    this.captureGraph(nodes);
    this.restoreGraph();
  }

  cancel() {
    if (!this.active) return;
    this.clearFrame();
    this.restoreGraph();
    this.clearDecorations();
    this.active = false;
    this.options.onEnd?.();
  }

  private restoreGraph() {
    this.options.scene.release(
      new Map(this.moving.map((node) => [node.id, node.position])),
    );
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
    this.options.scene.preview(positions);
    this.options.onPreview?.(positions);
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
