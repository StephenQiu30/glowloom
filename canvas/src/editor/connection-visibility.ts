// Adapted from the Glowloom workbench connection visibility index.
import type {CanvasConnection} from './infinite-canvas/schema.js';
import type {LayoutNode} from './projection.js';
import {canvasConnectionBounds} from './connection-geometry.js';
import {type CanvasSpatialBounds} from './spatial-index.js';
import {addIncidentConnections} from './infinite-canvas/graph-index.js';

type Edges = readonly Readonly<CanvasConnection>[];
type ConnectionLayout<N> = {
  nodeOrder: ReadonlyMap<string, number>;
  nodeById: ReadonlyMap<string, N>;
  displacedIDs: readonly string[];
};
type Visible<N, C> = {connection: C; from: N; to: N};

export function canvasConnectionInView(
  from: LayoutNode,
  to: LayoutNode,
  view: CanvasSpatialBounds,
) {
  const bounds = canvasConnectionBounds(
    {x: from.position.x + from.width, y: from.position.y + from.height / 2},
    {x: to.position.x, y: to.position.y + to.height / 2},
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
        order: ConnectionLayout<LayoutNode>['nodeOrder'];
        view: CanvasSpatialBounds;
        slots: Set<number>;
      }
    | undefined;
  return <N extends LayoutNode, C extends Readonly<CanvasConnection>>(
    edges: readonly C[],
    layout: ConnectionLayout<N>,
    view: CanvasSpatialBounds,
    dragging?: ReadonlySet<string> | null,
    resized?: N,
    hidden?: ReadonlySet<string>,
  ): Visible<N, C>[] => {
    if (!edges.length) return [];
    const {nodeOrder, nodeById, displacedIDs} = layout;
    if (
      base?.edges !== edges ||
      base.order !== nodeOrder ||
      base.view !== view
    ) {
      const slots = new Set<number>();
      edges.forEach((edge, i) => {
        const from = nodeById.get(edge.fromNodeId);
        const to = nodeById.get(edge.toNodeId);
        if (from && to && canvasConnectionInView(from, to, view)) slots.add(i);
      });
      // A snapshot rendered earlier may not include these displacements.
      // Include both sets so a discarded React render can't hide a path.
      addIncidentConnections(slots, edges, displacedIDs);
      base = {edges, order: nodeOrder, view, slots};
    }
    const slots = new Set(base.slots);
    addIncidentConnections(slots, edges, displacedIDs);
    if (dragging) addIncidentConnections(slots, edges, dragging);
    if (resized) addIncidentConnections(slots, edges, [resized.id]);
    const result: Visible<N, C>[] = [];
    for (const slot of [...slots].sort((a, b) => a - b)) {
      const connection = edges[slot]!;
      const {fromNodeId, toNodeId} = connection;
      if (hidden?.has(fromNodeId) || hidden?.has(toNodeId)) continue;
      const from =
        resized?.id === fromNodeId ? resized : nodeById.get(fromNodeId);
      const to = resized?.id === toNodeId ? resized : nodeById.get(toNodeId);
      if (
        from &&
        to &&
        (dragging?.has(from.id) ||
          dragging?.has(to.id) ||
          canvasConnectionInView(from, to, view))
      ) {
        result.push({connection, from, to});
      }
    }
    return result;
  };
}
