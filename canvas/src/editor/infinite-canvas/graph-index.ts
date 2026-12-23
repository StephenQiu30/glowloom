// Adapted from basketikun/infinite-canvas @ 1eff1c6, packages/workbench/src/lib/canvas/graph-index.ts
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
import type {CanvasConnection} from './schema.js';
type ReadonlyCanvasNode = {readonly id: string};
type ReadonlyCanvasConnection = Readonly<CanvasConnection>;
type NodeEntry = {node: ReadonlyCanvasNode; order: number};
type Adjacency = {
  upstream: Map<string, number[]>;
  downstream: Map<string, number[]>;
};

// 节点位置变化只替换节点快照，同一份连线仍可复用邻接表。
const nodesBySnapshot = new WeakMap<
  readonly ReadonlyCanvasNode[],
  ReadonlyMap<string, NodeEntry>
>();
const edgesBySnapshot = new WeakMap<
  readonly ReadonlyCanvasConnection[],
  Adjacency
>();

export function canvasNodeIndex<T extends ReadonlyCanvasNode>(
  nodes: readonly T[],
) {
  let index = nodesBySnapshot.get(nodes);
  if (!index) {
    index = new Map(nodes.map((node, order) => [node.id, {node, order}]));
    nodesBySnapshot.set(nodes, index);
  }
  return index as ReadonlyMap<string, {node: T; order: number}>;
}

function addEdge(index: Map<string, number[]>, id: string, slot: number) {
  const slots = index.get(id);
  if (slots) slots.push(slot);
  else index.set(id, [slot]);
}

function edgeIndex(edges: readonly ReadonlyCanvasConnection[]) {
  let adjacency = edgesBySnapshot.get(edges);
  if (!adjacency) {
    const upstream = new Map<string, number[]>();
    const downstream = new Map<string, number[]>();
    edges.forEach((edge, slot) => {
      addEdge(upstream, edge.toNodeId, slot);
      addEdge(downstream, edge.fromNodeId, slot);
    });
    adjacency = {upstream, downstream};
    edgesBySnapshot.set(edges, adjacency);
  }
  return adjacency;
}

export function addIncidentConnections(
  slots: Set<number>,
  edges: readonly ReadonlyCanvasConnection[],
  ids: Iterable<string>,
) {
  const {upstream, downstream} = edgeIndex(edges);
  for (const id of ids) {
    for (const slot of upstream.get(id) ?? []) slots.add(slot);
    for (const slot of downstream.get(id) ?? []) slots.add(slot);
  }
}

export function canvasIncidentConnections<C extends ReadonlyCanvasConnection>(
  edges: readonly C[],
  ids: Iterable<string>,
) {
  const slots = new Set<number>();
  addIncidentConnections(slots, edges, ids);
  return [...slots].sort((a, b) => a - b).map(slot => edges[slot]!);
}

export function canvasNeighbors<T extends ReadonlyCanvasNode>(
  graph: {
    nodes: readonly T[];
    connections: readonly ReadonlyCanvasConnection[];
  },
  nodeId: string,
  direction: keyof Adjacency,
  order: 'connection' | 'node',
) {
  const slots = edgeIndex(graph.connections)[direction].get(nodeId);
  const neighbors = slots?.map(slot => {
    const edge = graph.connections[slot]!;
    return direction === 'upstream' ? edge.fromNodeId : edge.toNodeId;
  });
  if (!neighbors) return [];
  const index = canvasNodeIndex(graph.nodes);
  const entries: {node: T; order: number}[] = [];
  for (const id of order === 'node' ? new Set(neighbors) : neighbors) {
    const entry = index.get(id);
    if (entry) entries.push(entry);
  }
  if (order === 'node') entries.sort((a, b) => a.order - b.order);
  return entries.map(entry => entry.node);
}
