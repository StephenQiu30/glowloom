// Adapted from basketikun/infinite-canvas @ 1eff1c6,
// packages/workbench/src/pages/canvas/project.tsx, viewBounds and visibleConnections.
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
import type {ViewportTransform} from '../viewport.js';
import {canvasConnectionBounds} from '../connection-geometry.js';
import type {CanvasState} from './session.js';
import {canvasNodeIndex} from './graph-index.js';

export function canvasViewBounds(
  viewport: ViewportTransform,
  size: {width: number; height: number},
  padding = 280,
) {
  const left = -viewport.x / viewport.k - padding;
  const top = -viewport.y / viewport.k - padding;
  return {
    left,
    top,
    right: left + size.width / viewport.k + padding * 2,
    bottom: top + size.height / viewport.k + padding * 2,
  };
}

export function visibleCanvas(
  {
    nodes,
    connections,
    selection,
    viewport,
  }: Pick<CanvasState, 'nodes' | 'connections' | 'selection' | 'viewport'>,
  size: {width: number; height: number},
) {
  if (!size.width || !size.height) return {nodes, connections};
  const viewBounds = canvasViewBounds(viewport, size);
  // Keep the active input mounted while scrolling. Bulk selection must not
  // turn a 10,000-node board into 10,000 React editors.
  const pinned = selection.length <= 12 ? new Set(selection) : undefined;
  const visibleNodes = nodes.filter(
    node =>
      pinned?.has(node.id) ||
      (node.position.x + node.width > viewBounds.left &&
        node.position.x < viewBounds.right &&
        node.position.y + node.height > viewBounds.top &&
        node.position.y < viewBounds.bottom),
  );
  const nodeById = canvasNodeIndex(nodes);
  const visibleConnections = connections.filter(connection => {
    const from = nodeById.get(connection.fromNodeId)?.node;
    const to = nodeById.get(connection.toNodeId)?.node;
    if (!from || !to) return false;
    if (pinned?.has(from.id) || pinned?.has(to.id)) return true;
    // The control-point hull must use the renderer's actual curve offset.
    const bounds = canvasConnectionBounds(
      {x: from.position.x + from.width, y: from.position.y + from.height / 2},
      {x: to.position.x, y: to.position.y + to.height / 2},
    );
    return (
      bounds.right > viewBounds.left &&
      bounds.left < viewBounds.right &&
      bounds.bottom > viewBounds.top &&
      bounds.top < viewBounds.bottom
    );
  });
  return {nodes: visibleNodes, connections: visibleConnections};
}
