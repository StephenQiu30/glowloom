// Geometry from Glowloom's pointer adaptation of basketikun/infinite-canvas
// @ 1eff1c6, packages/workbench/src/components/canvas/canvas-node.tsx, handleResizeMove.
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
import type {LayoutNode} from '../projection.js';
export type CanvasResizeHandle =
  | 'top-left'
  | 'top'
  | 'top-right'
  | 'right'
  | 'bottom-right'
  | 'bottom'
  | 'bottom-left'
  | 'left';

export type CanvasResizeRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export function canvasNodeResizeRect(node: LayoutNode): CanvasResizeRect {
  return {...node.position, width: node.width, height: node.height};
}

export function nodeHasResizeGeometry(
  node: LayoutNode,
  {x, y, width, height}: CanvasResizeRect,
): boolean {
  return (
    node.position.x === x &&
    node.position.y === y &&
    node.width === width &&
    node.height === height
  );
}

export function applyCanvasNodeResize<T extends LayoutNode>(
  node: T,
  rect: CanvasResizeRect,
): T {
  if (nodeHasResizeGeometry(node, rect)) return node;
  const {x, y, width, height} = rect;
  return {...node, position: {x, y}, width, height};
}

/** Keep the opposite edge/corner fixed; proportional side handles use the other axis's centre. */
export function resizeCanvasNode(
  rect: CanvasResizeRect,
  handle: CanvasResizeHandle,
  dx: number,
  dy: number,
  ratio?: number,
  minimum: {width: number; height: number} = {width: 220, height: 160},
): CanvasResizeRect {
  const left = handle.includes('left'),
    right = handle.includes('right');
  const top = handle.includes('top'),
    bottom = handle.includes('bottom');
  const horizontal = left || right,
    vertical = top || bottom;
  let width = horizontal
    ? Math.max(minimum.width, rect.width + (left ? -dx : dx))
    : rect.width;
  let height = vertical
    ? Math.max(minimum.height, rect.height + (top ? -dy : dy))
    : rect.height;
  if (ratio && Number.isFinite(ratio) && ratio > 0) {
    if (horizontal && (!vertical || Math.abs(dx) >= Math.abs(dy)))
      height = width / ratio;
    else width = height * ratio;
    const grow = Math.max(1, minimum.width / width, minimum.height / height);
    width *= grow;
    height *= grow;
  }
  return {
    x: left
      ? rect.x + rect.width - width
      : !horizontal
        ? rect.x + (rect.width - width) / 2
        : rect.x,
    y: top
      ? rect.y + rect.height - height
      : !vertical
        ? rect.y + (rect.height - height) / 2
        : rect.y,
    width,
    height,
  };
}
