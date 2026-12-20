import type { CanvasConnection, CanvasNodeData } from "../types/canvas.ts";
import { canvasConnectionBounds } from "./canvas-connection-geometry.ts";
import type { CanvasLayout } from "./canvas-layout-index.ts";
import type { CanvasSpatialBounds } from "./canvas-spatial-index.ts";

type Edges = readonly CanvasConnection[];
type Visible = {
  connection: CanvasConnection;
  from: CanvasNodeData;
  to: CanvasNodeData;
};

const adjacency = new WeakMap<Edges, Map<string, number[]>>();

function adjacent(edges: Edges) {
  const cached = adjacency.get(edges);
  if (cached) return cached;
  const slots = new Map<string, number[]>();
  edges.forEach(({ fromNodeId, toNodeId }, i) => {
    for (const id of [fromNodeId, toNodeId]) {
      const entries = slots.get(id);
      if (entries) entries.push(i);
      else slots.set(id, [i]);
    }
  });
  adjacency.set(edges, slots);
  return slots;
}

function addIncident(slots: Set<number>, edges: Edges, ids: Iterable<string>) {
  const index = adjacent(edges);
  for (const id of ids) {
    const entries = index.get(id);
    if (entries) for (const slot of entries) slots.add(slot);
  }
}

export function canvasIncidentConnections(edges: Edges, ids: Iterable<string>) {
  const slots = new Set<number>();
  addIncident(slots, edges, ids);
  return [...slots].sort((a, b) => a - b).map((slot) => edges[slot]);
}

function inView(
  from: CanvasNodeData,
  to: CanvasNodeData,
  view: CanvasSpatialBounds,
) {
  const bounds = canvasConnectionBounds(
    { x: from.position.x + from.width, y: from.position.y + from.height / 2 },
    { x: to.position.x, y: to.position.y + to.height / 2 },
  );
  return (
    bounds.right >= view.left &&
    bounds.left <= view.right &&
    bounds.bottom >= view.top &&
    bounds.top <= view.bottom
  );
}

/** Keep only slots. Re-read endpoints from the current graph, including
 * offscreen endpoints of a curve crossing the viewport. */
export function createVisibleConnectionSelector() {
  let base:
    | {
        edges: Edges;
        order: CanvasLayout["nodeOrder"];
        view: CanvasSpatialBounds;
        slots: Set<number>;
      }
    | undefined;
  return (
    edges: Edges,
    layout: CanvasLayout,
    view: CanvasSpatialBounds,
    dragging?: ReadonlySet<string> | null,
    resized?: CanvasNodeData,
  ): Visible[] => {
    if (!edges.length) return [];
    const { nodeOrder, nodeById, hiddenContainerMembers, displacedIDs } =
      layout;
    if (
      base?.edges !== edges ||
      base.order !== nodeOrder ||
      base.view !== view
    ) {
      const slots = new Set<number>();
      edges.forEach((edge, i) => {
        const from = nodeById.get(edge.fromNodeId);
        const to = nodeById.get(edge.toNodeId);
        if (from && to && inView(from, to, view)) slots.add(i);
      });
      // A snapshot rendered earlier may not include these displacements.
      // Include both sets so a discarded React render can't hide a path.
      addIncident(slots, edges, displacedIDs);
      base = { edges, order: nodeOrder, view, slots };
    }
    const slots = new Set(base.slots);
    addIncident(slots, edges, displacedIDs);
    if (dragging) addIncident(slots, edges, dragging);
    if (resized) addIncident(slots, edges, [resized.id]);
    const result: Visible[] = [];
    for (const slot of [...slots].sort((a, b) => a - b)) {
      const connection = edges[slot];
      const { fromNodeId, toNodeId } = connection;
      if (
        hiddenContainerMembers.has(fromNodeId) ||
        hiddenContainerMembers.has(toNodeId)
      )
        continue;
      const from =
        resized?.id === fromNodeId ? resized : nodeById.get(fromNodeId);
      const to = resized?.id === toNodeId ? resized : nodeById.get(toNodeId);
      if (
        from &&
        to &&
        (dragging?.has(from.id) ||
          dragging?.has(to.id) ||
          inView(from, to, view))
      ) {
        result.push({ connection, from, to });
      }
    }
    return result;
  };
}
