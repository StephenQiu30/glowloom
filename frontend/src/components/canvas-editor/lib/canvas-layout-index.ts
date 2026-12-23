import { canvasDisplayNames } from "../search/canvas-node-search-state.ts";
import type { CanvasNodeData } from "../types/canvas.ts";
import {
  containerKind,
  hiddenContainerMemberIDs,
} from "./canvas-containers.ts";
import {
  buildCanvasSpatialIndex,
  canvasNodeBounds,
  canvasBoundsIntersect,
  type CanvasSpatialBounds,
} from "@glowloom/canvas";

function buildLayout(nodes: CanvasNodeData[]) {
  const nodeOrder = new Map<string, number>();
  const groupSlots: number[] = [];
  const groupChildCountById = new Map<string, number>();
  const grid = buildCanvasSpatialIndex(
    nodes.map((node, index) => {
      nodeOrder.set(node.id, index);
      if (containerKind(node)) groupSlots.push(index);
      const parent = node.metadata?.groupId;
      if (parent)
        groupChildCountById.set(
          parent,
          (groupChildCountById.get(parent) ?? 0) + 1,
        );
      return { id: node.id, bounds: canvasNodeBounds(node), value: index };
    }),
  );
  return {
    grid,
    nodeOrder,
    groupSlots,
    groupChildCountById,
    displayNames: canvasDisplayNames(nodes),
    hiddenContainerMembers: hiddenContainerMemberIDs(nodes),
    changed: new Set<number>(),
  };
}

// The ordering already maps IDs to slots. Bind it to this immutable array
// without allocating a second 10,000-entry map on every peer update.
function indexNodes(
  nodes: CanvasNodeData[],
  order: ReadonlyMap<string, number>,
): ReadonlyMap<string, CanvasNodeData> {
  function* entries(): MapIterator<[string, CanvasNodeData]> {
    for (const node of nodes) yield [node.id, node];
  }
  return {
    size: order.size,
    get(id) {
      const index = order.get(id);
      return index === undefined ? undefined : nodes[index];
    },
    has: (id) => order.has(id),
    keys: () => order.keys(),
    values: () => nodes.values(),
    entries,
    [Symbol.iterator]: entries,
    forEach(callback, thisArg) {
      for (const node of nodes) callback.call(thisArg, node, node.id, this);
    },
  };
}

// The grid stores slots, never stale node objects. Keep a bounded set of
// displaced slots and query their latest bounds until the next rebuild.
function updateLayout(
  layout: ReturnType<typeof buildLayout>,
  before: CanvasNodeData[],
  nodes: CanvasNodeData[],
) {
  if (before.length !== nodes.length) return buildLayout(nodes);
  const changed = new Set(layout.changed);
  for (let i = 0; i < nodes.length; i++) {
    const old = before[i],
      next = nodes[i];
    if (old === next) continue;
    if (
      old.id !== next.id ||
      old.type !== next.type ||
      old.title !== next.title ||
      old.metadata?.groupId !== next.metadata?.groupId ||
      containerKind(old) !== containerKind(next)
    )
      return buildLayout(nodes);
    if (
      old.position.x !== next.position.x ||
      old.position.y !== next.position.y ||
      old.width !== next.width ||
      old.height !== next.height
    )
      changed.add(i);
    if (changed.size > 128) return buildLayout(nodes);
  }
  return { ...layout, changed };
}

/** One selector per editor. Previously returned queries stay immutable
 * even if React abandons a render or the user restores an earlier version. */
export function createCanvasLayoutSelector() {
  let previous:
    | { nodes: CanvasNodeData[]; layout: ReturnType<typeof buildLayout> }
    | undefined;
  return (nodes: CanvasNodeData[]) => {
    const layout = previous
      ? updateLayout(previous.layout, previous.nodes, nodes)
      : buildLayout(nodes);
    previous = { nodes, layout };
    return {
      nodes,
      displacedIDs: Array.from(layout.changed, (i) => nodes[i].id),
      nodeById: indexNodes(nodes, layout.nodeOrder),
      groups: layout.groupSlots.map((index) => nodes[index]),
      select(ids: ReadonlySet<string>) {
        // The first node in document order is the grid alignment anchor.
        if (ids.size > 32) return nodes.filter((node) => ids.has(node.id));
        const slots: number[] = [];
        for (const id of ids) {
          const index = layout.nodeOrder.get(id);
          if (index !== undefined) slots.push(index);
        }
        return slots.sort((a, b) => a - b).map((index) => nodes[index]);
      },
      groupChildCountById: layout.groupChildCountById,
      nodeOrder: layout.nodeOrder,
      hiddenContainerMembers: layout.hiddenContainerMembers,
      displayNames: layout.displayNames,
      query(bounds: CanvasSpatialBounds) {
        const slots = layout.grid.query(bounds);
        if (!layout.changed.size) return slots.map((i) => nodes[i]);
        const current = slots.filter((i) => !layout.changed.has(i));
        for (const i of layout.changed) {
          if (canvasBoundsIntersect(canvasNodeBounds(nodes[i]), bounds))
            current.push(i);
        }
        return current.sort((a, b) => a - b).map((i) => nodes[i]);
      },
    };
  };
}

export type CanvasLayout = ReturnType<
  ReturnType<typeof createCanvasLayoutSelector>
>;
