// Adapted from basketikun/infinite-canvas @ 1eff1c6,
// packages/workbench/src/lib/canvas/clipboard.ts. MIT, see infinite-canvas.txt.
// Copyright (c) 2026 basketikun. Media, task state and prompt tokens stay in the host.
import type {CanvasDocumentOp} from './apply.js';
import {nodeBounds} from './groups.js';
import type {CanvasState} from './session.js';
import type {CanvasGraph, Position} from './schema.js';

// A standalone fragment is self-contained. An incoming reference to a node
// outside the fragment cannot safely follow it to another editor.
export function copyFragment(
  snapshot: CanvasState,
  nodeIds: readonly string[],
): CanvasGraph {
  const selected = new Set(nodeIds);
  for (const node of snapshot.nodes) {
    if (node.metadata?.groupId && selected.has(node.metadata.groupId))
      selected.add(node.id);
  }
  const nodes = snapshot.nodes.filter(node => selected.has(node.id));
  if (nodes.length !== selected.size) throw new Error('NODE_NOT_FOUND');
  return structuredClone({
    nodes: nodes.map(node =>
      node.metadata?.groupId && !selected.has(node.metadata.groupId)
        ? {...node, metadata: {...node.metadata, groupId: undefined}}
        : node,
    ),
    connections: snapshot.connections.filter(
      edge => selected.has(edge.fromNodeId) && selected.has(edge.toNodeId),
    ),
  });
}

export function pasteFragment(fragment: CanvasGraph, position?: Position) {
  const bounds = nodeBounds(fragment.nodes);
  const dx = position ? position.x - (bounds.left + bounds.right) / 2 : 24;
  const dy = position ? position.y - (bounds.top + bounds.bottom) / 2 : 24;
  const ids = new Map(
    fragment.nodes.map(node => [node.id, crypto.randomUUID()]),
  );
  const nodes = fragment.nodes.map(node => {
    let metadata = node.metadata;
    if (metadata?.groupId !== undefined)
      metadata = {...metadata, groupId: ids.get(metadata.groupId)};
    return {
      ...node,
      id: ids.get(node.id)!,
      position: {x: node.position.x + dx, y: node.position.y + dy},
      metadata,
    };
  });
  const connections = fragment.connections.map(edge => ({
    ...edge,
    id: crypto.randomUUID(),
    fromNodeId: ids.get(edge.fromNodeId)!,
    toNodeId: ids.get(edge.toNodeId)!,
  }));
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
