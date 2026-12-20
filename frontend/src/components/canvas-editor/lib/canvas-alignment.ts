import { CANVAS_ALIGNMENT_DISTANCE } from "../constants/canvas-drag.ts";
import type { CanvasNodeData } from "../types/canvas.ts";
import type { CanvasLayout } from "./canvas-layout-index.ts";

function coordinates(nodes: CanvasNodeData[], axis: "x" | "y") {
  const values = new Float64Array(nodes.length * 3);
  let index = 0;
  for (const node of nodes) {
    const start = node.position[axis];
    const size = axis === "x" ? node.width : node.height;
    values[index++] = start;
    values[index++] = start + size / 2;
    values[index++] = start + size;
  }
  return values;
}

function indexAxis(nodes: CanvasNodeData[], axis: "x" | "y") {
  const bySlot = coordinates(nodes, axis);
  return { bySlot, sorted: bySlot.slice().sort() };
}

function lowerBound(values: Float64Array, point: number) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (values[mid] < point) low = mid + 1;
    else high = mid;
  }
  return low;
}

function stationaryAxis(
  { bySlot, sorted }: ReturnType<typeof indexAxis>,
  excluded: Set<number>,
  added: Float64Array,
) {
  const removed = new Map<number, number>();
  for (const slot of excluded) {
    for (let i = slot * 3; i < slot * 3 + 3; ++i) {
      const value = bySlot[i];
      removed.set(value, (removed.get(value) ?? 0) + 1);
    }
  }
  added.sort();

  // Searches always start at an end of a run of equal coordinates. Skip
  // exactly the excluded copies so another node can still supply that guide.
  function next(index: number, direction: 1 | -1) {
    while (index >= 0 && index < sorted.length) {
      const value = sorted[index];
      const count = removed.get(value);
      if (!count) return value;
      index += direction * count;
      if (sorted[index] === value) return value;
    }
    return direction * Infinity;
  }

  return {
    min: Math.min(next(0, 1), added[0] ?? Infinity),
    max: Math.max(next(sorted.length - 1, -1), added.at(-1) ?? -Infinity),
    closest(points: number[]) {
      let distance = CANVAS_ALIGNMENT_DISTANCE;
      let match: { offset: number; value: number } | undefined;
      for (const point of points) {
        const i = lowerBound(sorted, point);
        const j = lowerBound(added, point);
        const left = Math.max(next(i - 1, -1), added[j - 1] ?? -Infinity);
        const right = Math.min(next(i, 1), added[j] ?? Infinity);
        const value = point - left <= right - point ? left : right;
        const offset = value - point;
        if (Math.abs(offset) < distance) {
          distance = Math.abs(offset);
          match = { offset, value };
        }
      }
      return match;
    },
  };
}

// nodeOrder is shared only while the layout index tracks every displaced
// slot. Keep numeric coordinates, never an old graph or media references.
const indices = new WeakMap<
  CanvasLayout["nodeOrder"],
  {
    x: ReturnType<typeof indexAxis>;
    y: ReturnType<typeof indexAxis>;
    displacedIDs: string[];
  }
>();

export function hasCanvasAlignment(layout: CanvasLayout) {
  return indices.has(layout.nodeOrder);
}

export function canvasAlignment(
  nodes: CanvasNodeData[],
  moving: ReadonlySet<string>,
  layout?: CanvasLayout,
) {
  const current = layout?.nodes === nodes ? layout : undefined;
  let base = current && indices.get(current.nodeOrder);
  if (!base) {
    const source = current
      ? nodes
      : nodes.filter((node) => !moving.has(node.id));
    base = {
      x: indexAxis(source, "x"),
      y: indexAxis(source, "y"),
      displacedIDs: current?.displacedIDs ?? [],
    };
    if (current) indices.set(current.nodeOrder, base);
  }
  const excluded = new Set<number>();
  const added: CanvasNodeData[] = [];
  if (current) {
    // The first snapped drag may start on a newer snapshot than a later
    // undo. Replace the union of their displaced slots in either direction.
    const ids = new Set([
      ...moving,
      ...base.displacedIDs,
      ...current.displacedIDs,
    ]);
    for (const id of ids) {
      const slot = current.nodeOrder.get(id);
      if (slot === undefined) continue;
      excluded.add(slot);
      if (!moving.has(id)) added.push(nodes[slot]);
    }
  }
  return {
    x: stationaryAxis(base.x, excluded, coordinates(added, "x")),
    y: stationaryAxis(base.y, excluded, coordinates(added, "y")),
  };
}
