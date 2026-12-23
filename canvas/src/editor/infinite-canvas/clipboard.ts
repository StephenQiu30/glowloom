// Adapted from basketikun/infinite-canvas @ 1eff1c6,
// packages/workbench/src/lib/canvas/clipboard.ts. MIT, see infinite-canvas.txt.
// Copyright (c) 2026 basketikun. Media, task state and prompt tokens stay in the host.
import type {CanvasDocumentOp} from './apply.js';
import {nodeBounds} from './groups.js';

import type {
  CanvasGraph,
  Position,
  CanvasConnection,
  CanvasNodeData,
} from './schema.js';

type FragmentNode = Pick<CanvasNodeData, 'id' | 'position'> & {
  metadata?: {groupId?: string | undefined} | undefined;
};

export function captureCanvasSelection<
  N extends FragmentNode,
  C extends CanvasConnection,
>(
  nodes: readonly N[],
  connections: readonly C[],
  selected: ReadonlySet<string>,
) {
  const children = new Map<string, string[]>();
  for (const node of nodes) {
    const parent = node.metadata?.groupId;
    if (!parent) continue;
    const list = children.get(parent);
    if (list) list.push(node.id);
    else children.set(parent, [node.id]);
  }
  // A Set iterator visits appended IDs once, including descendants in reverse draw order.
  const ids = new Set(selected);
  for (const id of ids)
    for (const child of children.get(id) ?? []) ids.add(child);
  const copy = structuredClone({
    nodes: nodes.filter(node => ids.has(node.id)),
    connections: connections.filter(
      edge => ids.has(edge.fromNodeId) && ids.has(edge.toNodeId),
    ),
  });
  if (copy.nodes.length !== ids.size) throw new Error('NODE_NOT_FOUND');
  for (const node of copy.nodes) {
    if (node.metadata?.groupId && !ids.has(node.metadata.groupId))
      delete node.metadata.groupId;
  }
  return copy;
}

export function cloneCanvasFragment<
  N extends FragmentNode,
  C extends CanvasConnection,
>(
  fragment: {nodes: N[]; connections: C[]},
  offset: Position,
  newID: () => string = () => crypto.randomUUID(),
) {
  const {nodes, connections} = structuredClone(fragment);
  const ids = new Map(nodes.map(node => [node.id, newID()]));
  for (const node of nodes) {
    node.id = ids.get(node.id)!;
    node.position = {
      x: node.position.x + offset.x,
      y: node.position.y + offset.y,
    };
    if (node.metadata?.groupId)
      node.metadata = {
        ...node.metadata,
        groupId: ids.get(node.metadata.groupId),
      };
  }
  const edges = connections.filter(edge => {
    const from = ids.get(edge.fromNodeId),
      to = ids.get(edge.toNodeId);
    if (!from || !to) return false;
    edge.id = newID();
    edge.fromNodeId = from;
    edge.toNodeId = to;
    return true;
  });
  return {nodes, connections: edges, ids};
}

export function pasteFragment(fragment: CanvasGraph, position?: Position) {
  const bounds = nodeBounds(fragment.nodes);
  const dx = position ? position.x - (bounds.left + bounds.right) / 2 : 24;
  const dy = position ? position.y - (bounds.top + bounds.bottom) / 2 : 24;
  const {nodes, connections} = cloneCanvasFragment(fragment, {x: dx, y: dy});
  const ops: CanvasDocumentOp[] = [
    ...nodes.map(node => ({type: 'add_node' as const, node})),
    ...connections.map(connection => ({
      type: 'connect_nodes' as const,
      connection,
    })),
  ];
  return {
    ops,
    selection: nodes
      .filter(node => !node.metadata?.groupId)
      .map(node => node.id),
  };
}
